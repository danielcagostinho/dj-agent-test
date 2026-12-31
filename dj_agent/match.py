"""Does the library already have this track? Matching streaming-service tracks
(e.g. catalogue search results) against the files in the library folder.

Identity is (artist, title, version), and versions are strict: a remix is a
different track and never matches another cut. Allowances: "Original Mix"
means no version, and owning an extended cut counts as owning the shorter one
(an Extended Mix covers the original; "X Extended Remix" covers "X Remix"). Case, accents and
punctuation are ignored, and a track credited to several artists matches a
library file named after any of them (or all of them, "A & B"). A line with
no version credited to a remixer ("PAJANE - Alors On Danse", as tracklists
write it) is that remixer's remix of the title.
"""

from __future__ import annotations

import re
import unicodedata

_ORIGINAL = {"original", "original mix", "original version"}


def normalize(text: str | None) -> str:
    # Fold Latin accents only. Removing all combining marks would also
    # collapse distinct kana and strip vowel signs in other scripts.
    chars = []
    latin = False
    for c in unicodedata.normalize("NFKD", text or "").lower():
        if unicodedata.category(c).startswith("M"):
            if not latin:
                chars.append(c)
            continue
        latin = unicodedata.name(c, "").startswith("LATIN")
        chars.append(c if c.isalnum() else " ")
    return " ".join(unicodedata.normalize("NFC", "".join(chars)).split())


def usable_identity(title: str | None, version: str | None) -> bool:
    return any(c.isalnum() for c in normalize(title)) and (
        not (version or "").strip() or any(c.isalnum() for c in normalize(version))
    )


def _version(version: str | None) -> str:
    v = normalize(version)
    return "" if v in _ORIGINAL else v


def shorter_cut(version: str) -> str:
    """The cut an extended version extends (normalized versions)."""
    v = re.sub(r"\s+", " ", re.sub(r"\bextended\b", "", version)).strip()
    return "" if v in {"mix", "version", "original mix", "original"} else v


# A version that's someone's remix ("Pajane Remix", "Odd Mob Edit").
_REMIX_WORDS = re.compile(r"\b(remix|rmx|edit|rework|refix|flip|bootleg|vip|dub)\b")


def _contains(haystack: str, needle: str) -> bool:
    return bool(needle) and f" {needle} " in f" {haystack} "


class LibraryIndex:
    def __init__(self, rows: list[dict]):
        """`rows` have artist, title and version, as the library view returns
        (and anything else, e.g. a path, which `find` hands back)."""
        self._by_key: dict[tuple[str, str], list[dict]] = {}
        # Remixes by title, for tracklists that credit the remixer instead.
        self._remixes: dict[str, list[dict]] = {}
        for r in rows:
            if not usable_identity(r.get("title"), r.get("version")):
                continue
            title, version = normalize(r.get("title")), _version(r.get("version"))
            self._by_key.setdefault((title, version), []).append(r)
            if _REMIX_WORDS.search(version):
                self._remixes.setdefault(title, []).append(r)
            # An extended cut covers the shorter one ("AYYBO Extended Remix"
            # → "AYYBO Remix", "Extended Mix" → the original): for a DJ it's
            # the one to have. Not the other way round.
            shorter = shorter_cut(version)
            if shorter != version:
                self._by_key.setdefault((title, shorter), []).append(r)

    def find(self, track: dict) -> list[dict]:
        """The rows that are this track. `track` has artists (a list), title
        and version."""
        title, version = normalize(track.get("title")), _version(track.get("version"))
        names = [normalize(a) for a in track.get("artists") or [track.get("artist")]]
        if not usable_identity(track.get("title"), track.get("version")):
            return []
        candidates = [r for r in self._by_key.get((title, version), []) if self._credited(r, names)]
        if not candidates:
            if version:
                return []
            # "PAJANE - Alors On Danse", as sets' tracklists write a remix:
            # the remixer as the artist, no version. A remix of that title
            # by one of them ("Stromae - Alors On Danse (Pajane Remix)").
            # Not when they're the track's own artist too: that's the original.
            return [
                r
                for r in self._remixes.get(title, [])
                if any(_contains(_version(r.get("version")), n) for n in names if n)
                and not self._credited(r, names)
            ]
        return candidates

    @staticmethod
    def _credited(row: dict, names: list[str]) -> bool:
        """The row's artist is one of `names` (or names one of them)."""
        lib = normalize(row.get("artist"))
        return any(_contains(lib, n) or _contains(n, lib) for n in names)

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
