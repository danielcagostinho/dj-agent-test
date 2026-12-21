"""Importing songs from another folder into the library.

The one place the app writes into the user's music: by **copying** (the
originals are never touched) into a folder the user picks inside their library.
First a preview: what each audio file is (read from its name, as the library
reads it), its tidy "Artist - Title (Version)" name, and which files the library
already has as the same cut, so the user can compare before copying. Nothing in
the library is ever overwritten: a name already taken gets " (2)", " (3)", ….

Reviewed one by one (`approve_copy`, like Staging's Approve): the copy gets
the convention's name and the checked details written into its tags (and the
cover). Only the copy: the original stays exactly as it was.
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path

from dj_agent.library import AUDIO_EXTENSIONS, FilesystemLibrary, _parse_filename
from dj_agent.match import _version, credits, normalize, same_artists
from dj_agent.tagging import embed_cover, write_tags

_BAD_CHARS = re.compile(r"[\\/:]")
_DROP_CHARS = re.compile(r'[?*"<>|\x00-\x1f]')


def _clean(part: str) -> str:
    return re.sub(r"\s+", " ", _DROP_CHARS.sub("", _BAD_CHARS.sub("-", part))).strip()


def tidy_name(artist: str, title: str, version: str, ext: str) -> str:
    """The library's naming convention: "Artist - Title (Version).ext", safe as
    a filename (no folders, no characters a filesystem refuses)."""
    stem = f"{_clean(artist)} - {_clean(title)}" if artist else _clean(title)
    if version:
        stem += f" ({_clean(version)})"
    return f"{stem}{ext.lower()}"


def _song(title: str, version: str | None) -> tuple[str, str]:
    return normalize(title), _version(version)


_NUMBERED = re.compile(r"^(\d{1,3})(?:[._\-]\s*|\s+)(?=\S)")


def _drop_track_number(stem: str, known: set[str]) -> str:
    """A file name without its album track number ("13 ILLENIUM - …", "07 Bicep
    - …", "3. Four Tet - …"), when it's clearly one: zero-padded, followed by
    "." "-" or "_", or followed by an artist the library has. Otherwise the
    number is part of the artist's name (50 Cent, 2 Unlimited)."""
    # "130 - Stromae - Alors On Danse - Pajane Remix": a number, then the
    # artist and title after it.
    spaced = re.match(r"^\d{1,3}\s+-\s+(.+ - .+)$", stem)
    if spaced:
        return spaced.group(1)
    m = _NUMBERED.match(stem)
    if not m or " - " not in stem:
        return stem
    rest = stem[m.end() :]
    first = credits(rest.split(" - ", 1)[0])
    obvious = m.group(1).startswith("0") or not m.group(0)[len(m.group(1))].isspace()
    if obvious or (first and first[0] in known):
        return rest
    return stem


def preview(source: str | Path, library: str | Path) -> list[dict]:
    """The audio files under `source` (subfolders too), each with how it's read,
    its tidy name, and the library files that are the same cut."""
    # The library's files by song (title + version); the same cut is the same
    # song with a shared credited artist (as "In library" matches).
    have: dict[tuple, list[dict]] = {}
    for t in FilesystemLibrary(library).owned():
        p = Path(t.path)
        have.setdefault(_song(t.track.title, t.track.version), []).append(
            {
                "path": t.path,
                "file": p.name,
                "format": p.suffix.lower().lstrip("."),
                "size_mb": _mb(p),
                "artist": t.track.artist,
            }
        )
    # Artists the library already has: tells a rip's track number ("13
    # ILLENIUM - …") from an artist that starts with one ("50 Cent - …").
    known = {c for files in have.values() for d in files for c in credits(d["artist"])}
    out = []
    root = Path(source)
    for p in sorted(root.rglob("*"), key=lambda q: (len(q.relative_to(root).parts), str(q))):
        if not p.is_file() or p.suffix.lower() not in AUDIO_EXTENSIONS:
            continue
        t = _parse_filename(_drop_track_number(p.stem, known))
        out.append(
            {
                "path": str(p),
                "file": p.name,
                "folder": str(p.parent.relative_to(root)) if p.parent != root else "",
                "artist": t.artist,
                "title": t.title,
                "version": t.version or "",
                "format": p.suffix.lower().lstrip("."),
                "size_mb": _mb(p),
                "tidy_name": tidy_name(t.artist, t.title, t.version or "", p.suffix),
                "in_library": [
                    {k: v for k, v in d.items() if k != "artist"}
                    for d in have.get(_song(t.title, t.version), [])
                    if same_artists(d["artist"], t.artist)
                ],
            }
        )
    return out


def _mb(p: Path) -> float | None:
    try:
        return round(p.stat().st_size / 1_048_576, 2)
    except OSError:
        return None


def _inside(path: Path, root: Path) -> bool:
    path, root = path.resolve(), root.resolve()
    return path == root or root in path.parents


def _free(dest: Path) -> Path:
    """`dest`, or "name (2).ext", "name (3).ext"… if it's taken."""
    if not dest.exists():
        return dest
    n = 2
    while (candidate := dest.with_name(f"{dest.stem} ({n}){dest.suffix}")).exists():
        n += 1
    return candidate


def copy_into_library(
    picks: list[dict], *, source: str | Path, library: str | Path, folder: str
) -> list[dict]:
    """Copy the picked files (`path`, optional new name `rename`) into
    `folder` inside the library. Files must come from under `source`; nothing
    lands outside the library; nothing is overwritten. Checks everything
    before copying anything. Returns {from, to} per file."""
    source, library = Path(source), Path(library)
    dest_dir = library / folder
    if not _inside(dest_dir, library):
        raise ValueError("the destination must be inside your library")
    plan = []
    for pick in picks:
        src = Path(pick["path"])
        if not (_inside(src, source) and src.is_file() and src.suffix.lower() in AUDIO_EXTENSIONS):
            raise ValueError(f"not an audio file in the chosen folder: {src.name}")
        name = pick.get("rename") or src.name
        if (
            Path(name).name != name
            or name in {".", ".."}
            or Path(name).suffix.lower() not in AUDIO_EXTENSIONS
        ):
            raise ValueError(f"not a valid file name: {name}")
        plan.append((src, name))
    dest_dir.mkdir(parents=True, exist_ok=True)
    out = []
    for src, name in plan:
        dest = _free(dest_dir / name)
        shutil.copy2(src, dest)  # copy (with its dates); the original stays
        out.append({"from": str(src), "to": str(dest)})
    return out


def approve_copy(
    path: str,
    *,
    source: str | Path,
    library: str | Path,
    artist: str,
    title: str,
    version: str = "",
    genre: str = "",
    album: str = "",
    year: str = "",
    cover: bytes | None = None,
    cover_mime: str = "image/jpeg",
    folder: str = "",
) -> Path:
    """Copy one reviewed file from `source` into the library (`folder` inside
    it) as "Artist - Title (Version).ext", then write the details into the
    copy's tags. The original is never touched; a copy that can't be tagged is
    removed again. Returns where the copy went."""
    src, source, library = Path(path), Path(source), Path(library)
    if not (_inside(src, source) and src.is_file() and src.suffix.lower() in AUDIO_EXTENSIONS):
        raise ValueError("not an audio file in the folder being imported")
    dest_dir = library / folder
    if not _inside(dest_dir, library):
        raise ValueError("the destination must be inside your library")
    if not artist.strip() or not title.strip():
        raise ValueError("an artist and a title are needed")

    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = _free(dest_dir / tidy_name(artist.strip(), title.strip(), version.strip(), src.suffix))
    shutil.copy2(src, dest)
    full_title = f"{title.strip()} ({version.strip()})" if version.strip() else title.strip()
    writes = {"artist": artist.strip(), "title": full_title}
    for key, value in (("genre", genre), ("album", album), ("date", year)):
        if value and value.strip():
            writes[key] = value.strip()
    try:
        write_tags(str(dest), writes)
        if cover:
            embed_cover(str(dest), cover, cover_mime)
    except Exception:
        dest.unlink(missing_ok=True)  # only the copy just made
        raise
    return dest
