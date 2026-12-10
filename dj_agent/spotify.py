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
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.library import _FEAT_RE, _PAREN_RE, _VERSION_KEYWORDS

# The dj-agent-test app in the Spotify developer dashboard (Personal tier: the
# owner plus up to 5 allowlisted users). Not a secret. Override for testing.
CLIENT_ID = os.environ.get("DJ_AGENT_SPOTIFY_CLIENT_ID", "e49ca530693a4165b60bd51261b46ebc")
SCOPES = "playlist-read-private playlist-modify-private playlist-modify-public"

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
    def __init__(self, retry_after: int):
        super().__init__(f"Spotify rate limit: retry in {retry_after}s", 429)
        self.retry_after = retry_after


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
    return re.sub(r"\s+", " ", title).strip(), version


# ---- API -------------------------------------------------------------------------


def _image(images: list | None) -> str | None:
    return images[0]["url"] if images else None


def _track(t: dict) -> dict:
    title, version = parse_title(t.get("name") or "")
    artists = [a.get("name", "") for a in t.get("artists") or []]
    album = t.get("album") or {}
    return {
        "id": t.get("id"),
        "uri": t.get("uri"),
        "name": t.get("name"),
        "artist": ", ".join(artists),
        "artists": artists,
        "title": title,
        "version": version,
        "album": album.get("name"),
        "album_id": album.get("id"),
        "release_date": album.get("release_date"),
        "isrc": (t.get("external_ids") or {}).get("isrc"),  # deprecated but still sent
        "image": _image(album.get("images")),
        "duration_ms": t.get("duration_ms"),
        "url": (t.get("external_urls") or {}).get("spotify"),
    }


class SpotifyClient:
    def __init__(self, auth: SpotifyAuth, *, http: Http = urllib_http):
        self._auth = auth
        self._http = http
        self._me: dict | None = None

    def _call(self, method: str, path: str, *, params=None, body=None) -> dict | None:
        url = path if path.startswith("http") else f"{API}{path}"
        if params:
            url = f"{url}?{urllib.parse.urlencode(params)}"
        data = json.dumps(body).encode() if body is not None else None
        for attempt in range(2):
            token = self._auth.access_token(force_refresh=attempt > 0)
            headers = {"Authorization": f"Bearer {token}"}
            if data is not None:
                headers["Content-Type"] = "application/json"
            status, resp_headers, payload = self._http(method, url, headers, data)
            if status == 401 and attempt == 0:
                continue  # the access token was rejected: refresh once and retry
            if status == 429:
                retry = resp_headers.get("Retry-After") or resp_headers.get("retry-after")
                raise RateLimited(int(retry or 1))
            if status >= 400:
                message = (
                    ((payload or {}).get("error") or {}).get("message")
                    if isinstance((payload or {}).get("error"), dict)
                    else None
                )
                raise SpotifyError(message or f"Spotify returned {status}", status)
            return payload
        raise SpotifyError("Spotify rejected the sign-in", 401)

    def _pages(self, path: str, params: dict) -> list[dict]:
        out: list[dict] = []
        page = self._call("GET", path, params=params)
        while page:
            out.extend(page.get("items") or [])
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

    def create_playlist(self, name: str, *, public: bool = False) -> dict:
        created = self._call("POST", "/me/playlists", body={"name": name, "public": public})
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

    def search_tracks(self, query: str) -> list[dict]:
        page = self._call("GET", "/search", params={"q": query, "type": "track", "limit": 10})
        return [_track(t) for t in ((page or {}).get("tracks") or {}).get("items") or [] if t]
