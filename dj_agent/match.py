"""Does the library already have this track? Matching streaming-service tracks
(e.g. a Spotify playlist) against the files in the library folder.

Identity is (artist, title, version), and versions are strict: a remix is a
different track and never matches another cut. Allowances: "Original Mix"
means no version, and owning an extended cut counts as owning the shorter one
(an Extended Mix covers the original; "X Extended Remix" covers "X Remix"). Case, accents and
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


def shorter_cut(version: str) -> str:
    """The cut an extended version extends (normalized versions)."""
    v = re.sub(r"\s+", " ", re.sub(r"\bextended\b", "", version)).strip()
    return "" if v in {"mix", "version", "original mix", "original"} else v


def _contains(haystack: str, needle: str) -> bool:
    return bool(needle) and f" {needle} " in f" {haystack} "


class LibraryIndex:
    def __init__(self, rows: list[dict]):
        """`rows` have artist, title and version, as the library view returns
        (and anything else, e.g. a path, which `find` hands back)."""
        self._by_key: dict[tuple[str, str], list[dict]] = {}
        for r in rows:
            title, version = normalize(r.get("title")), _version(r.get("version"))
            self._by_key.setdefault((title, version), []).append(r)
            # An extended cut covers the shorter one ("AYYBO Extended Remix"
            # → "AYYBO Remix", "Extended Mix" → the original): for a DJ it's
            # the one to have. Not the other way round.
            shorter = shorter_cut(version)
            if shorter != version:
                self._by_key.setdefault((title, shorter), []).append(r)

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


_CREDIT_SPLIT = re.compile(r"\s*(?:,|;|&|\bx\b|\bvs\.?|\b(?:feat|ft)\.?)\s*", re.IGNORECASE)


def credits(artist: str | None) -> list[str]:
    """The artists in a credit, normalized ("13 ILLENIUM, Bastille & Dabin" →
    13 illenium, bastille, dabin)."""
    return [c for c in (normalize(p) for p in _CREDIT_SPLIT.split(artist or "")) if c]


def same_artists(a: str | None, b: str | None) -> bool:
    """Do two credits share an artist? (Either names one of the other's, even
    with extra words around it, like a rip's leading track number.)"""
    ca, cb = credits(a), credits(b)
    return any(_contains(x, y) or _contains(y, x) for x in ca for y in cb)
