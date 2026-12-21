"""The filesystem library — owned music read from a folder.

Identity is parsed from the filename, which follows the convention
'Artist - Title (Version).ext'.
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import re
from dataclasses import dataclass
from pathlib import Path

from dj_agent.track import Track

AUDIO_EXTENSIONS = {".mp3", ".flac", ".wav", ".aiff", ".aif"}

# A bare featured credit ending a title: "Title feat. X", "Title ft X".
_BARE_FEAT_RE = re.compile(r"\s+(?:feat|ft|featuring)\b\.?\s.*$", re.IGNORECASE)
# A parenthesised group (with any leading space, so removing it cleans up too).
_PAREN_RE = re.compile(r"\s*\(([^)]*)\)")
# A featured-artist credit — never a version, always stripped from the title.
_FEAT_RE = re.compile(r"^\s*(feat|ft)\b\.?", re.IGNORECASE)
# A parenthetical is a *version* only if it reads like one.
_VERSION_KEYWORDS = re.compile(
    r"\b(mix|remix|edit|extended|original|version|vip|dub|instrumental|"
    r"bootleg|flip|rework|refix|rmx|acapella|acappella)\b",
    re.IGNORECASE,
)

# A key after the title, as some uploads have it ("Title - 8A (126 (Extended))"
# or "Title - Fm"): the key, and anything after it.
# Or "Title (Extended) - 8A - 126": the BPM after another dash.
_AFTER_KEY = r"(?=\s*\(|\s+-\s+\d{2,3}(?:\.\d+)?\s*$|$)"
_KEY_TAIL_RE = re.compile(
    rf"\s+-\s+(?:1[0-2]|[1-9])[AB]{_AFTER_KEY}(.*)$|\s+-\s+[A-G][#b]?m?{_AFTER_KEY}(.*)$"
)
# A BPM after the version: "Title (Original Mix) 131".
_BPM_AFTER_VERSION_RE = re.compile(r"(?<=\))\s+(\d{2,3})$")
_INNER_PAREN_RE = re.compile(r"\(([^()]*)\)")


def _drop_key_tail(rest: str) -> str:
    """ "Title - 8A (126 (Extended))" → "Title (Extended)": the key and BPM go,
    a version among them stays."""
    m = _KEY_TAIL_RE.search(rest)
    if not m:
        return rest
    tail = m.group(1) if m.group(1) is not None else m.group(2) or ""
    versions = [v for v in _INNER_PAREN_RE.findall(tail) if _VERSION_KEYWORDS.search(v)]
    return rest[: m.start()] + (f" ({versions[-1].strip()})" if versions else "")


def _parse_filename(stem: str) -> Track:
    """Parse 'Artist - Title (Version)' from a filename stem.

    Featured-artist credits (feat. …) are stripped — they are never a version.
    A trailing parenthetical is the version only if it reads like one; anything
    else (a subtitle) stays in the title.
    """
    if " - " in stem:
        artist, rest = stem.split(" - ", 1)
    else:
        artist, rest = "", stem
    rest = _drop_key_tail(rest)
    m = _BPM_AFTER_VERSION_RE.search(rest)
    if m and 60 <= int(m.group(1)) <= 200:
        rest = rest[: m.start()]

    # Spotify-style "Title - AYYBO Remix (Extended)": a dash ending that reads
    # like a version is one (as if it were in brackets).
    m = re.match(r"^(.*?) - (.+)$", rest)
    if m and _VERSION_KEYWORDS.search(_PAREN_RE.sub("", m.group(2))):
        tail = m.group(2)
        main = _PAREN_RE.sub("", tail).strip()
        rest = f"{m.group(1)} ({main})" + "".join(g.group(0) for g in _PAREN_RE.finditer(tail))

    groups = list(_PAREN_RE.finditer(rest))
    remove_spans = []
    version = None
    for m in groups:
        content = m.group(1).strip()
        if _FEAT_RE.match(content):
            remove_spans.append(m.span())  # drop the credit entirely
        elif _VERSION_KEYWORDS.search(content):
            version = content  # last version-like group wins…
            remove_spans.append(m.span())  # …and none stay in the title

    title = rest
    for start, end in sorted(remove_spans, reverse=True):
        title = title[:start] + title[end:]
    title = _BARE_FEAT_RE.sub("", re.sub(r"\s+", " ", title).strip()).strip()

    return Track(artist=artist.strip(), title=title, version=version)


@dataclass
class LibraryTrack:
    """An owned track — identity plus its path."""

    track: Track
    path: str


def count_audio_files(folder: str | Path) -> int:
    """How many supported audio files sit under a folder (subfolders included).
    Used to preview a folder before it's saved as the library or staging folder."""
    root = Path(folder)
    if not root.is_dir():
        raise NotADirectoryError(f"not a folder: {root}")
    return sum(1 for p in root.rglob("*") if p.is_file() and p.suffix.lower() in AUDIO_EXTENSIONS)


def folder_fingerprint(folder: str | Path) -> str | None:
    """A short hash of the audio files under a folder (names, sizes, modified
    times), or None if the folder isn't there. The app polls it to notice tracks
    being added, removed, renamed or still copying in, without reloading the
    whole library. Stats files only; never opens them."""
    root = Path(folder)
    if not root.is_dir():
        return None
    entries: list[str] = []
    stack = [str(root)]
    while stack:
        with contextlib.suppress(OSError), os.scandir(stack.pop()) as it:
            for e in it:
                with contextlib.suppress(OSError):
                    if e.is_dir(follow_symlinks=False):
                        stack.append(e.path)
                    elif os.path.splitext(e.name)[1].lower() in AUDIO_EXTENSIONS:
                        st = e.stat()
                        entries.append(f"{e.path}\0{st.st_size}\0{st.st_mtime_ns}")
    entries.sort()
    return hashlib.sha1("\n".join(entries).encode(), usedforsecurity=False).hexdigest()[:16]


class FilesystemLibrary:
    """Owned music under a folder. Built from config.library_path."""

    def __init__(self, library_path: str | Path):
        self._root = Path(library_path)

    def owned(self) -> list[LibraryTrack]:
        out = []
        for path in sorted(self._root.rglob("*")):
            if path.is_file() and path.suffix.lower() in AUDIO_EXTENSIONS:
                out.append(LibraryTrack(track=_parse_filename(path.stem), path=str(path)))
        return out
