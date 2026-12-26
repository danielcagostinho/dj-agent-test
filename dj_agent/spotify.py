"""Spotify: sign in with PKCE, then read and edit the user's playlists.

The desktop app is a public client, so it uses Authorization Code + PKCE: no
client secret ships in the app. The browser sends the user back to the local
sidecar's /callback on 127.0.0.1 (Spotify accepts any loopback port for PKCE as
long as the path matches the URI registered in the dashboard).

Tokens are kept in ~/.dj-agent-test-app/spotify.json, readable only by the user.
Access tokens last an hour and are refreshed from the refresh token, which
Spotify may rotate (keep the new one) and which lasts 180 days from sign-in.

Endpoints follow the February 2026 Web API changes: /me/playlists,
/playlists/{id}/items (tracks under `item`), DELETE /me/library to remove a
playlist, search capped at 10 results. HTTP is injected so this is tested
without the network.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import json
import os
import re
import secrets
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.library import _BARE_FEAT_RE, _FEAT_RE, _PAREN_RE, _VERSION_KEYWORDS
from dj_agent.spotify_cache import SpotifyCache, ttl_for

# The dj-agent-test app in the Spotify developer dashboard (Personal tier: the
# owner plus up to 5 allowlisted users). Not a secret. Override for testing.
CLIENT_ID = os.environ.get("DJ_AGENT_SPOTIFY_CLIENT_ID", "e49ca530693a4165b60bd51261b46ebc")
SCOPES = "playlist-read-private playlist-modify-private playlist-modify-public"

# The dj-agent-test search proxy (worker/): searches, artists and releases for
# users who haven't connected Spotify, with the app's own token. Empty = none.
PROXY_URL = os.environ.get(
    "DJ_AGENT_SPOTIFY_PROXY",
    "https://dj-agent-test-spotify.dj-agent-test-spotify-proxy.workers.dev/v1",
)

AUTHORIZE_URL = "https://accounts.spotify.com/authorize"
TOKEN_URL = "https://accounts.spotify.com/api/token"
API = "https://api.spotify.com/v1"
DEFAULT_TOKEN_PATH = Path(DEFAULT_CONFIG_PATH).parent / "spotify.json"

# Refresh a little before expiry so a request never races the deadline.
_EXPIRY_MARGIN = 60

# (method, url, headers, body) -> (status, response headers, parsed JSON or None)
Http = Callable[[str, str, dict, bytes | None], tuple[int, dict, dict | None]]


class SpotifyError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class NotConnected(SpotifyError):
    """No usable Spotify sign-in: never connected, disconnected, or revoked."""


class RateLimited(SpotifyError):
    """Too many requests. `quota` means the developer account's quota is used up
    (Spotify says QUOTA_EXCEEDED), not a brief burst limit."""

    def __init__(self, retry_after: int, *, quota: bool = False):
        what = "Spotify quota used up" if quota else "Spotify rate limit"
        super().__init__(f"{what}: retry in {retry_after}s", 429)
        self.retry_after = retry_after
        self.quota = quota


def _tls() -> ssl.SSLContext:
    # A PyInstaller-frozen sidecar can't find the OS certificate store reliably;
    # use certifi's bundle so HTTPS verification works the same everywhere.
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


def urllib_http(method: str, url: str, headers: dict, body: bytes | None):
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20, context=_tls()) as res:
            raw = res.read()
            return res.status, dict(res.headers), json.loads(raw) if raw else None
    except urllib.error.HTTPError as err:
        raw = err.read()
        payload = None
        with contextlib.suppress(ValueError):
            payload = json.loads(raw) if raw else None
        return err.code, dict(err.headers or {}), payload


# ---- PKCE --------------------------------------------------------------------


def make_verifier() -> str:
    """A PKCE code verifier: 43-128 URL-safe characters."""
    return secrets.token_urlsafe(64)[:96]


def code_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


# ---- token storage -------------------------------------------------------------


class FileStore:
    """Tokens in a JSON file only the user can read (mode 600)."""

    def __init__(self, path: str | Path = DEFAULT_TOKEN_PATH):
        self._path = Path(path)

    def get(self) -> dict | None:
        try:
            return json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def set(self, tokens: dict) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(tokens, f)
        os.chmod(tmp, 0o600)
        tmp.replace(self._path)

    def clear(self) -> None:
        with contextlib.suppress(FileNotFoundError):
            self._path.unlink()


# ---- sign-in -------------------------------------------------------------------


class SpotifyAuth:
    def __init__(
        self,
        store: FileStore,
        *,
        http: Http = urllib_http,
        client_id: str = CLIENT_ID,
        clock: Callable[[], float] = time.time,
    ):
        self._store = store
        self._http = http
        self._client_id = client_id
        self._clock = clock
        # state -> (verifier, redirect_uri) for sign-ins in progress
        self._pending: dict[str, tuple[str, str]] = {}
        # Parallel requests must not refresh the token twice at once (a rotated
        # refresh token would invalidate the other attempt's).
        self._refresh_lock = threading.Lock()

    def begin(self, redirect_uri: str) -> str:
        """Start a sign-in; returns the URL to open in the user's browser."""
        verifier, state = make_verifier(), secrets.token_urlsafe(24)
        self._pending = {state: (verifier, redirect_uri)}  # only the latest attempt
        query = urllib.parse.urlencode(
            {
                "client_id": self._client_id,
                "response_type": "code",
                "redirect_uri": redirect_uri,
                "state": state,
                "scope": SCOPES,
                "code_challenge_method": "S256",
                "code_challenge": code_challenge(verifier),
            }
        )
        return f"{AUTHORIZE_URL}?{query}"

    def complete(self, code: str, state: str) -> None:
        """Finish a sign-in from the browser callback's code + state."""
        pending = self._pending.pop(state, None)
        if pending is None:
            raise SpotifyError("sign-in expired or didn't come from this app", 400)
        verifier, redirect_uri = pending
        tokens = self._token_request(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "client_id": self._client_id,
                "code_verifier": verifier,
            }
        )
        self._save(tokens, refresh_token=tokens.get("refresh_token"))

    def connected(self) -> bool:
        return bool((self._store.get() or {}).get("refresh_token"))

    def access_token(self, *, force_refresh: bool = False) -> str:
        with self._refresh_lock:
            return self._access_token(force_refresh)

    def _access_token(self, force_refresh: bool) -> str:
        tokens = self._store.get() or {}
        if not tokens.get("refresh_token"):
            raise NotConnected("Spotify isn't connected")
        fresh = tokens.get("expires_at", 0) - _EXPIRY_MARGIN > self._clock()
        if tokens.get("access_token") and fresh and not force_refresh:
            return tokens["access_token"]
        try:
            new = self._token_request(
                {
                    "grant_type": "refresh_token",
                    "refresh_token": tokens["refresh_token"],
                    "client_id": self._client_id,
                }
            )
        except SpotifyError as err:
            if err.status in (400, 401):  # invalid_grant: revoked or expired
                self.disconnect()
                raise NotConnected("Spotify sign-in expired; connect again") from err
            raise
        # Spotify may rotate the refresh token; if it does, the old one stops working.
        self._save(new, refresh_token=new.get("refresh_token") or tokens["refresh_token"])
        return new["access_token"]

    def disconnect(self) -> None:
        self._store.clear()

    def _token_request(self, form: dict) -> dict:
        status, _, payload = self._http(
            "POST",
            TOKEN_URL,
            {"Content-Type": "application/x-www-form-urlencoded"},
            urllib.parse.urlencode(form).encode(),
        )
        if status != 200 or not payload or "access_token" not in payload:
            detail = (payload or {}).get("error", "token request failed")
            raise SpotifyError(f"Spotify sign-in failed: {detail}", status)
        return payload

    def _save(self, tokens: dict, *, refresh_token: str | None) -> None:
        self._store.set(
            {
                "access_token": tokens["access_token"],
                "refresh_token": refresh_token,
                "expires_at": self._clock() + int(tokens.get("expires_in", 3600)),
            }
        )


# ---- titles --------------------------------------------------------------------

# Spotify writes versions as "Title - Extended Mix"; the library as "(Extended Mix)".
_DASH_SUFFIX = re.compile(r"^(?P<title>.+?)\s+-\s+(?P<suffix>[^-]+)$")


def parse_title(name: str) -> tuple[str, str]:
    """Split a Spotify track name into (title, version), library-style: a version
    only if it reads like one; featured credits dropped."""
    title, version = name, ""
    m = _DASH_SUFFIX.match(name)
    if m and _VERSION_KEYWORDS.search(m.group("suffix")):
        title, version = m.group("title"), m.group("suffix").strip()
    spans = []
    for g in _PAREN_RE.finditer(title):
        content = g.group(1).strip()
        if _FEAT_RE.match(content):
            spans.append(g.span())
        elif not version and _VERSION_KEYWORDS.search(content):
            version = content
            spans.append(g.span())
    for start, end in sorted(spans, reverse=True):
        title = title[:start] + title[end:]
    title = _BARE_FEAT_RE.sub("", re.sub(r"\s+", " ", title).strip())
    return title.strip(), version


# ---- API -------------------------------------------------------------------------


def _image(images: list | None) -> str | None:
    return images[0]["url"] if images else None


def _track(t: dict, album: dict | None = None) -> dict:
    """A track for the app. `album` fills in for album-page tracks, which Spotify
    sends without their album."""
    title, version = parse_title(t.get("name") or "")
    artists = [a.get("name", "") for a in t.get("artists") or []]
    album = t.get("album") or album or {}
    return {
        "id": t.get("id"),
        "uri": t.get("uri"),
        "name": t.get("name"),
        "artist": ", ".join(artists),
        "artists": artists,
        "artist_refs": [
            {"id": a.get("id"), "name": a.get("name", "")}
            for a in t.get("artists") or []
            if a.get("id")
        ],
        "title": title,
        "version": version,
        "album": album.get("name"),
        "album_id": album.get("id"),
        "release_date": album.get("release_date"),
        "isrc": (t.get("external_ids") or {}).get("isrc"),  # deprecated but still sent
        "image": _image(album.get("images")),
        "duration_ms": t.get("duration_ms"),
        "track_number": t.get("track_number"),
        "url": (t.get("external_urls") or {}).get("spotify"),
    }


def _releases_from(raw: list[dict]) -> list[dict]:
    """Releases for the app, newest first, minus repeats for other markets."""
    seen: set[tuple[str, str]] = set()
    releases = []
    for r in raw:
        group = r.get("album_group") or r.get("album_type") or "album"
        key = ((r.get("name") or "").lower(), group)
        if key in seen:  # the same release listed again for another market
            continue
        seen.add(key)
        releases.append(_release(r))
    releases.sort(key=lambda r: (r["release_date"] or "", r["name"] or ""), reverse=True)
    return releases


def _popular_from(artist_id: str, tracks: list[dict], count: int) -> list[dict]:
    """Search results narrowed to the artist's own songs, one copy of each cut."""
    seen: set[tuple[str, str]] = set()
    out = []
    for t in tracks:
        if artist_id not in {a["id"] for a in t["artist_refs"]}:
            continue  # search matched loosely; not this artist's song
        key = (t["title"].lower(), (t["version"] or "").lower())
        if key in seen:  # the same cut on another release
            continue
        seen.add(key)
        out.append(t)
    return out[:count]


def _bundle_tracks(bundle: dict) -> list[dict]:
    return [
        _track(t)
        for page in bundle.get("searches") or []
        for t in ((page or {}).get("tracks") or {}).get("items") or []
        if t
    ]


MAX_RELEASES = 200  # enough for any DJ's purposes; prolific artists have thousands
ALL_GROUPS = "album,single,appears_on"
PAGE = 10  # the most Spotify returns per page on the Personal tier
PARALLEL = 3  # concurrent page requests: quick, but gentle on the shared quota


def _release(r: dict) -> dict:
    date = r.get("release_date") or ""
    return {
        "id": r.get("id"),
        "uri": r.get("uri"),
        "name": r.get("name"),
        "group": r.get("album_group") or r.get("album_type") or "album",
        "type": r.get("album_type") or "album",
        "release_date": date,
        "year": date[:4],
        "total_tracks": r.get("total_tracks"),
        "image": _image(r.get("images")),
        "artists": [a.get("name", "") for a in r.get("artists") or []],
        "artist_refs": [
            {"id": a.get("id"), "name": a.get("name", "")}
            for a in r.get("artists") or []
            if a.get("id")
        ],
        "url": (r.get("external_urls") or {}).get("spotify"),
    }


# A brief rate limit (Retry-After up to this many seconds) is waited out and the
# request retried, up to RATE_LIMIT_RETRIES times, so the user never sees it.
SHORT_WAIT = 5
RATE_LIMIT_RETRIES = 2


class SpotifyClient:
    def __init__(
        self,
        auth: SpotifyAuth | None,
        *,
        http: Http = urllib_http,
        sleep: Callable[[float], None] = time.sleep,
        api_base: str = API,
        cache: SpotifyCache | None = None,
    ):
        """With `auth`, calls Spotify as the signed-in user. Without it, calls the
        search proxy at `api_base`, which uses the app's own token (catalogue
        only: no playlists or anything personal)."""
        self._auth = auth
        self._http = http
        self._sleep = sleep
        self._api = api_base.rstrip("/")
        self._cache = cache  # catalogue answers kept on disk (dj_agent.spotify_cache)
        # The page and its Popular list come from one bundle: fetch it once.
        self._bundles: dict[str, tuple[float, dict]] = {}
        self._me: dict | None = None

    def _call(self, method: str, path: str, *, params=None, body=None) -> dict | None:
        url = path if path.startswith("http") else f"{self._api}{path}"
        if self._api != API and url.startswith(API):
            url = self._api + url[len(API) :]  # Spotify's paging links, via the proxy
        if params:
            url = f"{url}?{urllib.parse.urlencode(params)}"
        data = json.dumps(body).encode() if body is not None else None
        # Public catalogue answers (search, artists, releases) are reused from disk.
        rel = (
            url[len(self._api) :] if url.startswith(self._api) else urllib.parse.urlparse(url).path
        )
        ttl = ttl_for(rel) if method == "GET" and self._cache else None
        if ttl:
            hit = self._cache.get(url)
            if hit is not None:
                return hit
        refreshed = False
        waits = 0
        while True:
            if self._auth is None:
                # The app's proxy: the app's name (Cloudflare blocks Python's
                # default user agent) and the tester's sign-in.
                from dj_agent import account

                headers = account.current().headers()
            else:
                token = self._auth.access_token(force_refresh=refreshed)
                headers = {"Authorization": f"Bearer {token}"}
            if data is not None:
                headers["Content-Type"] = "application/json"
            status, resp_headers, payload = self._http(method, url, headers, data)
            if status == 401 and not refreshed and self._auth is not None:
                refreshed = True  # the access token was rejected: refresh once and retry
                continue
            if status == 401 and self._auth is None:
                from dj_agent import account

                account.current().rejected()  # the proxy wants a (fresh) sign-in
                raise SpotifyError("Sign in to dj-agent-test (Settings → Account) to use this", 401)
            if status == 429:
                retry = resp_headers.get("Retry-After") or resp_headers.get("retry-after")
                retry_after = int(retry or 1)
                error = (payload or {}).get("error") if isinstance(payload, dict) else None
                quota = isinstance(error, dict) and error.get("reason") == "QUOTA_EXCEEDED"
                if not quota and retry_after <= SHORT_WAIT and waits < RATE_LIMIT_RETRIES:
                    waits += 1
                    self._sleep(retry_after)
                    continue
                raise RateLimited(retry_after, quota=quota)
            if status >= 400:
                message = (
                    ((payload or {}).get("error") or {}).get("message")
                    if isinstance((payload or {}).get("error"), dict)
                    else None
                )
                raise SpotifyError(message or f"Spotify returned {status}", status)
            no_store = "no-store" in str(
                resp_headers.get("Cache-Control") or resp_headers.get("cache-control") or ""
            )
            if ttl and isinstance(payload, dict) and not no_store:
                self._cache.put(url, payload, ttl)
            return payload

    def _pages(self, path: str, params: dict, *, max_items: int | None = None) -> list[dict]:
        out: list[dict] = []
        page = self._call("GET", path, params=params)
        while page:
            out.extend(page.get("items") or [])
            if max_items is not None and len(out) >= max_items:
                return out[:max_items]
            nxt = page.get("next")
            page = self._call("GET", nxt) if nxt else None
        return out

    def me(self) -> dict:
        if self._me is None:
            u = self._call("GET", "/me") or {}
            self._me = {
                "id": u.get("id"),
                "display_name": u.get("display_name") or u.get("id"),
                "image": _image(u.get("images")),
            }
        return self._me

    def _playlist(self, p: dict, me_id: str | None) -> dict:
        summary = p.get("items") if isinstance(p.get("items"), dict) else p.get("tracks") or {}
        owner = (p.get("owner") or {}).get("id")
        return {
            "id": p.get("id"),
            "name": p.get("name"),
            "owner": (p.get("owner") or {}).get("display_name") or owner,
            "owned": owner is not None and owner == me_id,
            "collaborative": bool(p.get("collaborative")),
            "public": p.get("public"),
            "image": _image(p.get("images")),
            "total": (summary or {}).get("total", 0),
            "url": (p.get("external_urls") or {}).get("spotify"),
        }

    def playlists(self) -> list[dict]:
        me_id = self.me()["id"]
        return [self._playlist(p, me_id) for p in self._pages("/me/playlists", {"limit": 50})]

    def playlist_items(self, playlist_id: str) -> list[dict]:
        rows = self._pages(f"/playlists/{playlist_id}/items", {"limit": 100})
        out = []
        for row in rows:
            t = row.get("item") or row.get("track")  # `track` is the pre-2026 name
            if not t or row.get("is_local") or t.get("type", "track") != "track":
                continue
            out.append({**_track(t), "added_at": row.get("added_at")})
        return out

    def create_playlist(
        self, name: str, *, public: bool = False, description: str | None = None
    ) -> dict:
        body: dict = {"name": name, "public": public}
        if description:
            # Spotify takes one line, up to 300 characters.
            body["description"] = " ".join(description.split())[:300]
        created = self._call("POST", "/me/playlists", body=body)
        return self._playlist(created or {}, self.me()["id"])

    def add_items(self, playlist_id: str, uris: list[str]) -> None:
        for i in range(0, len(uris), 100):
            self._call("POST", f"/playlists/{playlist_id}/items", body={"uris": uris[i : i + 100]})

    def remove_items(self, playlist_id: str, uris: list[str]) -> None:
        for i in range(0, len(uris), 100):
            batch = [{"uri": u} for u in uris[i : i + 100]]
            self._call("DELETE", f"/playlists/{playlist_id}/items", body={"items": batch})

    def remove_playlist(self, playlist_id: str) -> None:
        """Remove a playlist from the user's library. Spotify has no true delete:
        this is "unfollow", and for the owner the playlist disappears from their
        account."""
        self._call("DELETE", "/me/library", params={"uris": f"spotify:playlist:{playlist_id}"})

    def album_label(self, album_id: str) -> str | None:
        """The record label, from the album (tracks don't carry it)."""
        return (self._call("GET", f"/albums/{album_id}") or {}).get("label") or None

    def artist_releases(self, artist_id: str, groups: str = ALL_GROUPS) -> list[dict]:
        """All of an artist's releases in the given groups (album, single,
        appears_on), newest first, duplicates for other markets removed. Spotify
        returns 10 per page; after the first, the rest are fetched in parallel."""
        return self._releases(artist_id, groups, all_pages=True)[0]

    def _releases(self, artist_id: str, groups: str, *, all_pages: bool) -> tuple[list, int]:
        path = f"/artists/{artist_id}/albums"

        def page(offset: int) -> dict:
            params = {"include_groups": groups, "limit": PAGE}
            if offset:
                params["offset"] = offset
            return self._call("GET", path, params=params) or {}

        first = page(0)
        total = min(int(first.get("total") or 0), MAX_RELEASES)
        raw = list(first.get("items") or [])
        offsets = list(range(PAGE, total, PAGE)) if all_pages else []
        if offsets:
            with ThreadPoolExecutor(max_workers=PARALLEL) as pool:
                for p in pool.map(page, offsets):
                    raw.extend(p.get("items") or [])

        return _releases_from(raw[:MAX_RELEASES]), total

    @property
    def _via_proxy(self) -> bool:
        return self._auth is None and self._api != API

    def _artist_bundle(self, artist_id: str) -> dict:
        """The proxy's whole-artist-page answer (/dj/artist/{id}, outside /v1)."""
        held = self._bundles.get(artist_id)
        if held and time.monotonic() - held[0] < 600:
            return held[1]
        root = self._api[: -len("/v1")] if self._api.endswith("/v1") else self._api
        bundle = self._call("GET", f"{root}/dj/artist/{artist_id}") or {}
        self._bundles[artist_id] = (time.monotonic(), bundle)
        return bundle

    def artist_tracks(self, artist_id: str, name: str, count: int = 20) -> list[dict]:
        """The artist's songs, most popular first, as a stand-in for Spotify's
        top tracks (blocked on the Personal tier): Spotify's search ranking is
        popularity-weighted. Keeps only tracks that credit this artist, and one
        copy of each cut."""
        query = f'artist:"{name}"'

        def page(offset: int) -> list[dict]:
            params = {"q": query, "type": "track", "limit": PAGE}
            if offset:
                params["offset"] = offset
            found = self._call("GET", "/search", params=params) or {}
            return [_track(t) for t in (found.get("tracks") or {}).get("items") or [] if t]

        # Search repeats a cut across its releases, so look further than `count`.
        offsets = list(range(0, max(count, PAGE) + PAGE, PAGE))
        if self._via_proxy:  # the bundle already holds these searches
            bundle = self._artist_bundle(artist_id)
            return _popular_from(artist_id, _bundle_tracks(bundle), count)
        with ThreadPoolExecutor(max_workers=PARALLEL) as pool:
            pages = list(pool.map(page, offsets))
        return _popular_from(artist_id, [t for p in pages for t in p], count)

    def artist_page(self, artist_id: str, groups: str = ALL_GROUPS) -> dict:
        """An artist and their first page of releases (the rest on request, via
        artist_releases: every page costs Spotify quota). Spotify no longer gives
        Personal-tier apps top tracks or related artists. The artist and the
        releases are fetched at the same time."""
        if self._via_proxy and groups == "album,single":
            # One request to the proxy, which gathers (and caches, for every
            # tester) the artist, their first releases and their Popular songs.
            bundle = self._artist_bundle(artist_id)
            a = bundle.get("artist") or {}
            rel = bundle.get("releases")  # None: Spotify limited them just now
            unavailable = rel is None
            total = min(int((rel or {}).get("total") or 0), MAX_RELEASES)
            releases = _releases_from((rel or {}).get("items") or [])
        else:
            unavailable = False
            with ThreadPoolExecutor(max_workers=1) as pool:
                artist = pool.submit(self._call, "GET", f"/artists/{artist_id}")
                releases, total = self._releases(artist_id, groups, all_pages=False)
                a = artist.result() or {}
        return {
            "artist": {
                "id": a.get("id"),
                "uri": a.get("uri"),
                "name": a.get("name"),
                "image": _image(a.get("images")),
                "url": (a.get("external_urls") or {}).get("spotify"),
            },
            "releases": releases,
            "total_releases": total,
            "more": total > PAGE,
            "releases_unavailable": unavailable,
        }

    def album_page(self, album_id: str) -> dict:
        """A release with its tracks and label, in one call (plus pages for very
        long releases)."""
        album = self._call("GET", f"/albums/{album_id}") or {}
        page = album.get("tracks") or {}
        items = list(page.get("items") or [])
        nxt = page.get("next")
        while nxt:
            more = self._call("GET", nxt) or {}
            items.extend(more.get("items") or [])
            nxt = more.get("next")
        return {
            "album": {**_release(album), "label": album.get("label")},
            "tracks": [_track(t, album) for t in items if t],
        }

    def search_preview(self, query: str) -> dict:
        """Top artists and tracks for a partial query, in one call: the
        as-you-type preview."""
        page = (
            self._call("GET", "/search", params={"q": query, "type": "artist,track", "limit": 5})
            or {}
        )
        artists = [
            {
                "id": a.get("id"),
                "uri": a.get("uri"),
                "name": a.get("name"),
                "image": _image(a.get("images")),
                "url": (a.get("external_urls") or {}).get("spotify"),
            }
            for a in (page.get("artists") or {}).get("items") or []
            if a
        ]
        tracks = [_track(t) for t in (page.get("tracks") or {}).get("items") or [] if t]
        return {"artists": artists, "tracks": tracks}

    def search_tracks(self, query: str, offset: int = 0) -> list[dict]:
        """Up to 10 tracks (the most Spotify returns per search on the Personal
        tier); `offset` pages through more."""
        params = {"q": query, "type": "track", "limit": 10}
        if offset:
            params["offset"] = max(0, min(int(offset), 990))
        page = self._call("GET", "/search", params=params)
        return [_track(t) for t in ((page or {}).get("tracks") or {}).get("items") or [] if t]
