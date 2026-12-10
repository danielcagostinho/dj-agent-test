"""The music catalogue, from Deezer's public API: track searches, artists,
releases, labels and genres, for every lookup the app makes (search, tracklist
matching, the metadata scan, Import).

No key and no account: each user's app asks Deezer directly, so every user has
their own allowance (about 50 requests per 5 seconds) instead of sharing the
developer's Spotify quota. Answers come back in the same shapes as
`dj_agent.spotify` (tracks, releases, artist and album pages), with
`uri: "deezer:track:<id>"`, Deezer links, and `source: "deezer"`. Spotify stays
for the user's own playlists. Answers are kept on disk (`SpotifyCache`).
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable

from dj_agent.spotify import RateLimited, SpotifyError, parse_title

API = "https://api.deezer.com"
PAGE = 25
MAX_RELEASES = 200
QUOTA_WAIT = 5.0  # Deezer counts requests per 5 seconds
QUOTA_RETRIES = 2
CACHE_FOR = {
    "/search": 86_400,  # searches: a day
    "/artist": 21_600,  # artists and their releases: 6 hours
    "/album": 86_400,
    "/track": 86_400,
}
# Deezer's release kinds → the app's groups (as Spotify's album_group).
_GROUPS = {"album": "album", "single": "single", "ep": "single", "compile": "compilation"}


def _http(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "dj-agent-test (desktop app)"})
    with urllib.request.urlopen(req, timeout=15) as res:
        return json.loads(res.read() or b"{}")


def _id(x) -> str | None:
    return str(x) if x is not None else None


def _cover(album: dict) -> str | None:
    # 500px: sharp enough everywhere, and lighter on Deezer's image server.
    return album.get("cover_big") or album.get("cover_medium") or album.get("cover_xl") or None


def _track(t: dict, album: dict | None = None) -> dict:
    """A Deezer track in the app's shape. `album` fills in for release-page
    tracks, whose own album entry is bare."""
    album = {**(album or {}), **{k: v for k, v in (t.get("album") or {}).items() if v}}
    name = t.get("title") or ""
    title, version = parse_title(name)
    people = t.get("contributors") or ([t["artist"]] if t.get("artist") else [])
    artists = [a.get("name", "") for a in people]
    return {
        "id": _id(t.get("id")),
        "uri": f"deezer:track:{t.get('id')}",
        "source": "deezer",
        "name": name,
        "artist": ", ".join(artists),
        "artists": artists,
        "artist_refs": [
            {"id": _id(a.get("id")), "name": a.get("name", "")} for a in people if a.get("id")
        ],
        "title": title,
        "version": version,
        "album": album.get("title"),
        "album_id": _id(album.get("id")),
        "release_date": album.get("release_date"),
        "isrc": t.get("isrc"),
        "image": _cover(album),
        "duration_ms": (t.get("duration") or 0) * 1000 or None,
        "track_number": t.get("track_position"),
        "url": t.get("link"),
        "preview_url": t.get("preview") or None,
    }


def _release(a: dict) -> dict:
    date = a.get("release_date") or ""
    people = a.get("contributors") or ([a["artist"]] if a.get("artist") else [])
    return {
        "id": _id(a.get("id")),
        "uri": f"deezer:album:{a.get('id')}",
        "source": "deezer",
        "name": a.get("title"),
        "group": _GROUPS.get(a.get("record_type") or "album", "album"),
        "type": a.get("record_type") or "album",
        "release_date": date,
        "year": date[:4],
        "total_tracks": a.get("nb_tracks"),
        "image": _cover(a),
        "artists": [p.get("name", "") for p in people],
        "artist_refs": [
            {"id": _id(p.get("id")), "name": p.get("name", "")} for p in people if p.get("id")
        ],
        "url": a.get("link")
        or (f"https://www.deezer.com/album/{a.get('id')}" if a.get("id") else None),
    }


def _artist(a: dict) -> dict:
    return {
        "id": _id(a.get("id")),
        "uri": f"deezer:artist:{a.get('id')}",
        "source": "deezer",
        "name": a.get("name"),
        "image": a.get("picture_big") or a.get("picture_medium") or a.get("picture_xl"),
        "url": a.get("link")
        or (f"https://www.deezer.com/artist/{a.get('id')}" if a.get("id") else None),
    }


class DeezerClient:
    def __init__(
        self,
        *,
        http: Callable[[str], dict] = _http,
        cache=None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self._http = http
        self._cache = cache
        self._sleep = sleep

    def _get(self, path: str, **params) -> dict:
        query = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        url = f"{API}{path}" + (f"?{query}" if query else "")
        ttl = next((s for prefix, s in CACHE_FOR.items() if path.startswith(prefix)), None)
        if ttl and self._cache and (hit := self._cache.get(url)) is not None:
            return hit
        for attempt in range(QUOTA_RETRIES + 1):
            try:
                data = self._http(url) or {}
            except urllib.error.HTTPError as exc:
                raise SpotifyError(f"Deezer answered {exc.code}", status=502) from exc
            except (OSError, ValueError) as exc:
                raise SpotifyError("couldn't reach Deezer", status=502) from exc
            err = data.get("error") if isinstance(data, dict) else None
            if not err:
                break
            if err.get("code") == 4:  # "Quota limit exceeded": per 5 seconds
                if attempt < QUOTA_RETRIES:
                    self._sleep(QUOTA_WAIT)
                    continue
                raise RateLimited(int(QUOTA_WAIT))
            if err.get("code") == 800:  # "no data": e.g. an unknown id
                raise SpotifyError("not found on Deezer", status=404)
            raise SpotifyError(f"Deezer: {err.get('message') or 'error'}", status=502)
        if ttl and self._cache:
            self._cache.put(url, data, ttl)
        return data

    # ---- searches ---------------------------------------------------------------

    def search_tracks(self, query: str, offset: int = 0) -> list[dict]:
        page = self._get("/search", q=query, limit=10, index=max(0, int(offset)) or None)
        return [_track(t) for t in page.get("data") or [] if t.get("type", "track") == "track"]

    def search_preview(self, query: str) -> dict:
        artists = self._get("/search/artist", q=query, limit=5).get("data") or []
        return {"artists": [_artist(a) for a in artists], "tracks": self.search_tracks(query)[:5]}

    # ---- releases and artists ------------------------------------------------------

    def _album(self, album_id: str) -> dict:
        return self._get(f"/album/{album_id}")

    def album_label(self, album_id: str) -> str | None:
        return self._album(album_id).get("label") or None

    def album_genres(self, album_id: str) -> list[str]:
        return [
            g.get("name", "") for g in (self._album(album_id).get("genres") or {}).get("data") or []
        ]

    def album_page(self, album_id: str) -> dict:
        a = self._album(album_id)
        tracks = (a.get("tracks") or {}).get("data") or []
        return {
            "album": {**_release(a), "label": a.get("label")},
            "tracks": [_track(t, a) for t in tracks],
        }

    def _releases(self, artist_id: str, groups: str, *, limit: int) -> tuple[list[dict], int]:
        wanted = set(groups.split(","))
        page = self._get(f"/artist/{artist_id}/albums", limit=limit)
        releases = [_release(a) for a in page.get("data") or []]
        releases = [r for r in releases if r["group"] in wanted]
        releases.sort(key=lambda r: (r["release_date"] or "", r["name"] or ""), reverse=True)
        return releases, min(int(page.get("total") or len(releases)), MAX_RELEASES)

    def artist_releases(self, artist_id: str, groups: str = "album,single") -> list[dict]:
        return self._releases(artist_id, groups, limit=MAX_RELEASES)[0]

    def artist_page(self, artist_id: str, groups: str = "album,single") -> dict:
        releases, total = self._releases(artist_id, groups, limit=PAGE)
        return {
            "artist": _artist(self._get(f"/artist/{artist_id}")),
            "releases": releases,
            "total_releases": total,
            "more": total > PAGE,
            "releases_unavailable": False,
        }

    def artist_tracks(self, artist_id: str, name: str = "", count: int = 20) -> list[dict]:
        """The artist's top tracks (Deezer has them; Spotify's are blocked)."""
        page = self._get(f"/artist/{artist_id}/top", limit=count)
        return [_track(t) for t in page.get("data") or []]

    def album(self, album_id: str) -> dict:
        """The release itself (label, date, genres), for the metadata scan."""
        a = self._album(album_id)
        return {
            **_release(a),
            "label": a.get("label") or None,
            "genres": [g.get("name", "") for g in (a.get("genres") or {}).get("data") or []],
        }
