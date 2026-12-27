"""Buying a track on the iTunes Store: the track's own page when Apple's
public search finds it, else a search on Apple's site. (Beatport is a plain
search link, built in the window.)

Only on request (a click), and only the track's artist, title and version
leave the app.
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from collections.abc import Callable

from dj_agent.catalogue import parse_title
from dj_agent.match import _version, normalize, same_artists

_ITUNES_SEARCH = "https://itunes.apple.com/search"


def store_query(artist: str, title: str, version: str | None) -> str:
    """ "Artist Title Version", without an original-mix version (stores leave
    it off)."""
    parts = [artist, title, version if _version(version) else ""]
    return " ".join(p.strip() for p in parts if p and p.strip())


def _http(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "dj-agent-test (desktop app)"})
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read() or b"{}")


def _country(country: str | None) -> str:
    c = (country or "").upper()
    return c if re.fullmatch(r"[A-Z]{2}", c) else "US"


class ItunesStore:
    def __init__(self, http: Callable[[str], dict] = _http):
        self._http = http
        self._cache: dict[tuple[str, str], dict] = {}

    def find(
        self, artist: str, title: str, version: str | None, *, country: str | None = None
    ) -> dict:
        """{found, url, price?}: the track's iTunes Store page (opened in the
        Music app's store), or a search on Apple's site when it isn't found."""
        cc = _country(country)
        term = store_query(artist, title, version)
        key = (cc, normalize(term))
        if key not in self._cache:
            self._cache[key] = self._lookup(artist, title, version, term, cc)
        return self._cache[key]

    def _lookup(self, artist, title, version, term, cc) -> dict:
        q = urllib.parse.urlencode(
            {"term": term, "country": cc, "media": "music", "entity": "song", "limit": 25}
        )
        try:
            results = self._http(f"{_ITUNES_SEARCH}?{q}").get("results") or []
        except (OSError, ValueError):
            results = []
        want = (normalize(title), _version(version))
        for r in results:
            name, ver = parse_title(r.get("trackName") or "")
            if (normalize(name), _version(ver)) != want:
                continue
            if not same_artists(r.get("artistName"), artist) or not r.get("trackViewUrl"):
                continue
            sep = "&" if "?" in r["trackViewUrl"] else "?"
            hit = {"found": True, "url": f"{r['trackViewUrl']}{sep}app=itunes"}
            if r.get("trackPrice") and r.get("currency"):
                hit["price"] = f"{r['trackPrice']:.2f} {r['currency']}"
            return hit
        search = urllib.parse.urlencode({"term": term})
        return {"found": False, "url": f"https://music.apple.com/{cc.lower()}/search?{search}"}
