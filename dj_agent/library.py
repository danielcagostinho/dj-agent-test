"""The filesystem library — owned music read from a folder.

Identity is parsed from the filename, which follows the convention
'Artist - Title (Version).ext'.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from dj_agent.track import Track

AUDIO_EXTENSIONS = {".mp3", ".flac", ".wav", ".aiff", ".aif"}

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

    groups = list(_PAREN_RE.finditer(rest))
    remove_spans = []
    version = None
    for m in groups:
        content = m.group(1).strip()
        if _FEAT_RE.match(content):
            remove_spans.append(m.span())  # drop the credit entirely
        elif _VERSION_KEYWORDS.search(content):
            version = content  # last version-like group wins
            version_span = m.span()
    if version is not None:
        remove_spans.append(version_span)

    title = rest
    for start, end in sorted(remove_spans, reverse=True):
        title = title[:start] + title[end:]
    title = re.sub(r"\s+", " ", title).strip()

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
