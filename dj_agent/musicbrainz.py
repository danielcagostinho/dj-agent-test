"""Genres from MusicBrainz, looked up by ISRC (which the catalogue gives us).

ISRC -> recording (its own genres, voted on by MusicBrainz editors); if the
recording has none, the artist's genres. Spotify no longer shares genres with
apps on its Personal tier, so this is where genre comes from.

MusicBrainz asks API users to identify themselves and to make about one request
a second; "busy" (503) means slow down. Both are honoured here. HTTP is
injected for tests.
"""

from __future__ import annotations

import contextlib
import json
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable

API = "https://musicbrainz.org/ws/2"
USER_AGENT = "dj-agent-test/0.1 ( https://github.com/danielcagostinho/dj-agent-releases )"
MIN_INTERVAL = 1.1  # seconds between requests
MAX_GENRES = 3
BUSY_RETRIES = 3

# (url, headers) -> (status, parsed JSON or None)
Http = Callable[[str, dict], tuple[int, dict | None]]


class MusicBrainzError(Exception):
    pass


def urllib_http(url: str, headers: dict) -> tuple[int, dict | None]:
    try:
        import certifi

        ctx = ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20, context=ctx) as res:
            return res.status, json.loads(res.read() or b"null")
    except urllib.error.HTTPError as err:
        payload = None
        with contextlib.suppress(ValueError):
            payload = json.loads(err.read() or b"null")
        return err.code, payload


def _top(genres: list[dict] | None) -> list[str]:
    ranked = sorted(genres or [], key=lambda g: (-int(g.get("count") or 0), g.get("name", "")))
    return [g["name"].title() for g in ranked[:MAX_GENRES] if g.get("name")]


class MusicBrainz:
    def __init__(
        self,
        *,
        http: Http = urllib_http,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._http = http
        self._sleep = sleep
        self._clock = clock
        self._last: float | None = None
        self._artist_genres: dict[str, list[str]] = {}

    def _get(self, path: str, params: dict) -> dict | None:
        url = f"{API}{path}?{urllib.parse.urlencode({**params, 'fmt': 'json'})}"
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        for attempt in range(BUSY_RETRIES + 1):
            if self._last is not None:
                wait = MIN_INTERVAL - (self._clock() - self._last)
                if wait > 0:
                    self._sleep(wait)
            status, payload = self._http(url, headers)
            self._last = self._clock()
            if status == 503:  # busy: back off and retry
                if attempt < BUSY_RETRIES:
                    self._sleep(MIN_INTERVAL * (attempt + 2))
                    continue
                raise MusicBrainzError("MusicBrainz is busy; try again later")
            if status == 404:
                return None
            if status != 200:
                raise MusicBrainzError(f"MusicBrainz returned {status}")
            return payload
        return None

    def genres_for_isrc(self, isrc: str) -> list[str]:
        """Up to three genres for the recording with this ISRC, most voted first.
        Empty if MusicBrainz doesn't know it."""
        found = self._get(f"/isrc/{urllib.parse.quote(isrc)}", {})
        recordings = (found or {}).get("recordings") or []
        if not recordings:
            return []
        rec = self._get(f"/recording/{recordings[0]['id']}", {"inc": "genres artists"}) or {}
        genres = _top(rec.get("genres"))
        if genres:
            return genres
        credits = rec.get("artist-credit") or []
        artist_id = (credits[0].get("artist") or {}).get("id") if credits else None
        if not artist_id:
            return []
        if artist_id not in self._artist_genres:
            artist = self._get(f"/artist/{artist_id}", {"inc": "genres"}) or {}
            self._artist_genres[artist_id] = _top(artist.get("genres"))
        return self._artist_genres[artist_id]
