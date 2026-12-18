"""Rekordbox's collection, from the XML it exports (File → Export Collection
in xml format), to tell which library tracks it doesn't have yet.

Read-only, and only that export: Rekordbox's own database (master.db) is never
opened. Each collection track's `Location` is a file URL; a library file at
that path is "in" Rekordbox, the same track (artist, title and version, from
the file name) at another path is "moved" (Rekordbox shows it missing, but it
isn't one to add), anything else is "out".
"""

from __future__ import annotations

import os
import re
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path, PurePath

from dj_agent.library import _parse_filename
from dj_agent.match import _version, normalize


def location_to_path(location: str) -> str:
    """A collection track's `Location` ("file://localhost/Users/…") as a path."""
    rest = location.removeprefix("file://localhost").removeprefix("file://")
    path = urllib.parse.unquote(rest)
    if re.match(r"^/[A-Za-z]:/", path):  # Windows: "/C:/Music/…"
        path = path[1:]
    return path


def _path_key(path: str) -> str:
    """Paths as the file system compares them on macOS and Windows: any case,
    either Unicode form, either slash."""
    return unicodedata.normalize("NFC", path.replace("\\", "/")).casefold()


def _identity(path: str) -> tuple[str, str, str]:
    t = _parse_filename(PurePath(path.replace("\\", "/")).stem)
    return (normalize(t.artist), normalize(t.title), _version(t.version))


class RekordboxCollection:
    def __init__(self, paths: list[str]):
        self._paths = paths
        self._keys = {_path_key(p) for p in paths}
        self._identities = {_identity(p) for p in paths}

    @property
    def tracks(self) -> int:
        return len(self._paths)

    def status(self, path: str) -> str:
        """In Rekordbox ("in"), the same track at another path ("moved"), or "out"."""
        if _path_key(path) in self._keys:
            return "in"
        return "moved" if _identity(path) in self._identities else "out"

    def missing(self) -> list[str]:
        """Collection tracks whose file isn't there any more."""
        return [p for p in self._paths if not os.path.exists(p)]


def read_collection(xml_path: str | Path) -> RekordboxCollection:
    """Read an exported collection. ValueError if it isn't one."""
    paths: list[str] = []
    root_seen = False
    try:
        for event, el in ET.iterparse(str(xml_path), events=("start", "end")):
            if event == "start":
                if not root_seen:
                    if el.tag != "DJ_PLAYLISTS":
                        raise ValueError("not a Rekordbox collection export")
                    root_seen = True
                continue
            if el.tag == "TRACK" and el.get("Location"):
                # Playlist entries are TRACKs too, but only by Key: skipped.
                paths.append(location_to_path(el.get("Location", "")))
            if el.tag in ("TRACK", "NODE"):
                el.clear()
    except (OSError, ET.ParseError) as exc:
        raise ValueError(f"couldn't read it as a Rekordbox export: {exc}") from exc
    if not root_seen:
        raise ValueError("not a Rekordbox collection export")
    return RekordboxCollection(paths)
