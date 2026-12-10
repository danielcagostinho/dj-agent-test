"""Does the library already have this track? Matching streaming-service tracks
(e.g. a Spotify playlist) against the files in the library folder.

Identity is (artist, title, version), and versions are strict: a remix or an
Extended Mix is a different track and never matches another cut. The one
allowance is that "Original Mix" means no version. Case, accents and
punctuation are ignored, and a track credited to several artists matches a
library file named after any of them (or all of them, "A & B").
"""

from __future__ import annotations

import re
import unicodedata

_ORIGINAL = {"original", "original mix", "original version"}


def normalize(text: str | None) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _version(version: str | None) -> str:
    v = normalize(version)
    return "" if v in _ORIGINAL else v


def _contains(haystack: str, needle: str) -> bool:
    return bool(needle) and f" {needle} " in f" {haystack} "


class LibraryIndex:
    def __init__(self, rows: list[dict]):
        """`rows` have artist, title and version, as the library view returns
        (and anything else, e.g. a path, which `find` hands back)."""
        self._by_key: dict[tuple[str, str], list[dict]] = {}
        for r in rows:
            key = (normalize(r.get("title")), _version(r.get("version")))
            self._by_key.setdefault(key, []).append(r)

    def find(self, track: dict) -> list[dict]:
        """The rows that are this track. `track` has artists (a list), title
        and version."""
        candidates = self._by_key.get(
            (normalize(track.get("title")), _version(track.get("version")))
        )
        if not candidates:
            return []
        names = [normalize(a) for a in track.get("artists") or [track.get("artist")]]
        return [
            r
            for r in candidates
            if any(
                _contains(lib, n) or _contains(n, lib)
                for lib in [normalize(r.get("artist"))]
                for n in names
            )
        ]

    def owns(self, track: dict) -> bool:
        return bool(self.find(track))
