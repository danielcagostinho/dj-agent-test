"""Other versions of a track: remixes, edits, dubs, VIPs, found in the catalogue
(Deezer) for a library track. The original cut (original mix, extended, radio
edit) and the version the user already has are left out, and each remix comes
once (its extended and radio cuts are one remix).
"""

from __future__ import annotations

import re
from collections.abc import Callable

from dj_agent.match import _version, normalize, same_artists, usable_identity

PAGES = 2  # Deezer search pages of 10, per query

# Versions that are the original cut, just longer or shorter.
_PLAIN = {"radio edit", "radio", "edit", "radio mix", "club mix", "single", "single version"}


def cut(version: str | None) -> str:
    """Which remix a version is, "" for the original cut. Length doesn't
    count: "X Remix", "X Extended Remix" and "X Remix (Radio Edit)" are all
    "x"; "Extended Mix" and "Radio Edit" are the original. (Normalized.)"""
    v = _version(version)
    if v in _PLAIN:
        return ""
    v = re.sub(r"\s+", " ", re.sub(r"\b(extended|radio|club)\b", " ", v)).strip()
    if v in {"", "mix", "version", "edit"}:
        return ""
    # "X Remix" -> "x"; a bare "Remix" (whose, it doesn't say) stays "remix".
    return re.sub(r"\s+(remix|mix|version|edit)(\s+edit)?$", "", v) or v


def find_remixes(
    artist: str, title: str, version: str | None, search: Callable[[str, int], list[dict]]
) -> list[dict]:
    """Catalogue tracks that are another version of `title` by `artist`."""
    want = normalize(title)
    have = cut(version)
    seen: set[str] = set()
    found: list[dict] = []
    # With the artist first; then the title alone, since Deezer finds nothing
    # for a credit it can't split ("Illenium Said The Sky Seven Lions"). The
    # artist check keeps other songs of the same name out.
    for query in (f"{artist} {title} remix", f"{title} remix"):
        for page in range(PAGES):
            batch = search(query, page * 10)
            for t in batch:
                if normalize(t.get("title")) != want:
                    continue
                if not same_artists(t.get("artist"), artist):
                    continue
                c = cut(t.get("version"))
                if not c or c == have or c in seen:
                    continue
                seen.add(c)
                found.append(t)
            if len(batch) < 10:
                break
    return found


def is_extended(version: str | None) -> bool:
    return "extended" in normalize(version).split()


def shorter_cuts(artist: str, title: str, version: str | None, rows: list[dict]) -> list[dict]:
    """The library rows an extended cut supersedes: the same track, the same
    remix (or the original), in a shorter cut. Nothing if `version` isn't an
    extended cut."""
    if not is_extended(version) or not usable_identity(title, version):
        return []
    want, c = normalize(title), cut(version)
    return [
        r
        for r in rows
        if usable_identity(r.get("title"), r.get("version"))
        and normalize(r.get("title")) == want
        and same_artists(r.get("artist"), artist)
        and cut(r.get("version")) == c
        and not is_extended(r.get("version"))
    ]
