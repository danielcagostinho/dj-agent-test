"""Rekordbox's collection, from the XML it exports (File → Export Collection
in xml format), to tell which library tracks it doesn't have yet; and playlists
for Rekordbox to import, in the same format, in the app's own file (Rekordbox
shows it under "rekordbox xml" once chosen in its preferences).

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


def path_to_location(path: str) -> str:
    """A path as a collection track's `Location` (the reverse of the below)."""
    path = path.replace("\\", "/")
    if re.match(r"^[A-Za-z]:/", path):  # Windows: "C:/Music/…" → "/C:/Music/…"
        return "file://localhost/" + path[:2] + urllib.parse.quote(path[2:], safe="/")
    return "file://localhost" + urllib.parse.quote(path, safe="/")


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


def _name(t: dict) -> str:
    version = (t.get("version") or "").strip()
    return f"{t.get('title') or ''} ({version})" if version else t.get("title") or ""


# Placeholders for tracks the user doesn't have: "track" (not downloaded
# yet) or "id" (an ID: not out, or not identified). Seen in the title column,
# by colour (Rekordbox's red and purple) and in the comment.
_PLACEHOLDER = {
    "track": ("[Missing] ", "0xFF0000", "Not downloaded yet"),
    "id": ("[ID] ", "0x660099", "ID: not out yet, or not identified"),
}


def write_silence(path: str | Path, seconds: float = 1.0) -> None:
    """A short silent WAV: a placeholder Rekordbox will import (it refuses a
    track whose file isn't there)."""
    import wave

    rate = 44100
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))


# Rekordbox's names for file types, in its XML's Kind.
_KINDS = {
    "mp3": "MP3 File",
    "wav": "WAV File",
    "aif": "AIFF File",
    "aiff": "AIFF File",
    "flac": "FLAC File",
    "m4a": "M4A File",
}


def _rb_name(name: str) -> str:
    """Rekordbox cuts a playlist name at "#": a look-alike sign instead."""
    return name.replace("#", "\uff03")


def build_import_xml(
    playlists: list[tuple[str, list[dict]]],
    layout: list[str | tuple[str, list[str]]] | None = None,
) -> str:
    """Playlists of library tracks (path, artist, title, version; album, year,
    bpm if known) as a Rekordbox XML: each track once in the collection,
    each playlist in order without repeats. A row with `missing` ("track"
    or "id") is a placeholder (a silent file), marked in its title, colour
    and comment.

    A row with `cues` (dj_agent.cues.place) gets them as hot cues, with its
    `seconds`: Rekordbox only takes cues for a track it doesn't have yet,
    and only with the file's Kind, TotalTime and AverageBpm (tested in
    Rekordbox 7.3).

    `layout` places them: a playlist's name at the top, or (folder, names) for
    a folder of them (Rekordbox imports a dragged folder whole). Without it,
    every playlist at the top."""
    ids: dict[str, int] = {}
    root = ET.Element("DJ_PLAYLISTS", Version="1.0.0")
    ET.SubElement(root, "PRODUCT", Name="dj-agent-test", Version="1", Company="")
    collection = ET.SubElement(root, "COLLECTION")
    top = ET.SubElement(ET.SubElement(root, "PLAYLISTS"), "NODE", Type="0", Name="ROOT")
    by_name = dict(playlists)

    def add(parent: ET.Element, name: str) -> None:
        if name in by_name:
            _playlist(
                ET.SubElement(parent, "NODE", Name=_rb_name(name), Type="1", KeyType="0"),
                by_name[name],
            )

    def _playlist(node: ET.Element, tracks: list[dict]) -> None:
        seen: set[str] = set()
        for t in tracks:
            path = t.get("path")
            # A track once per playlist; a placeholder wherever its gap is.
            if not path or (path in seen and not t.get("missing")):
                continue
            seen.add(path)
            if path not in ids:
                ids[path] = len(ids) + 1
                prefix, colour, comment = _PLACEHOLDER.get(t.get("missing") or "", ("", "", ""))
                attrs = {
                    "TrackID": str(ids[path]),
                    "Name": prefix + _name(t),
                    "Artist": t.get("artist") or "",
                    "Album": t.get("album") or "",
                    "Year": str(t.get("year") or ""),
                    "AverageBpm": f"{t['bpm']:.2f}" if t.get("bpm") else "",
                    # No key: the library's are Camelot ("8A"), Rekordbox's
                    # musical ("Am"); it works keys out itself on import.
                    "Location": path_to_location(path),
                    # A placeholder (a silent file): says what it stands for.
                    "Comments": comment,
                    "Colour": colour,
                }
                cues = t.get("cues") or []
                if cues:
                    attrs["Kind"] = _KINDS.get(Path(path).suffix.lower().lstrip("."), "")
                    attrs["TotalTime"] = str(int(t.get("seconds") or 0) or "")
                track = ET.SubElement(collection, "TRACK", {k: v for k, v in attrs.items() if v})
                for c in cues:
                    r, g, b = c["rgb"]
                    ET.SubElement(
                        track,
                        "POSITION_MARK",
                        Name=c["name"],
                        Type="0",
                        Start=f"{c['time']:.3f}",
                        Num=str(c["num"]),  # -1: a memory cue
                        Red=str(r),
                        Green=str(g),
                        Blue=str(b),
                    )
            ET.SubElement(node, "TRACK", Key=str(ids[path]))
        node.set("Entries", str(len(node)))

    for entry in layout if layout is not None else [n for n, _ in playlists]:
        if isinstance(entry, str):
            add(top, entry)
            continue
        folder_name, names = entry
        folder = ET.SubElement(top, "NODE", Type="0", Name=_rb_name(folder_name))
        for n in names:
            add(folder, n)
        folder.set("Count", str(len(folder)))
    top.set("Count", str(len(top)))
    collection.set("Entries", str(len(ids)))
    ET.indent(root)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"
