"""Approving a staging download, the full dj-agent app's way.

The user checks (and edits) a download's details in Staging, then Approves:
the file is quality-checked, a backup copy is kept, the details are written
into its tags (artist, title with version, genre, album, year, cover), it's
renamed "Artist - Title (Version).ext" and moved into the library. A file that
fails the quality check is left in staging, untouched. Nothing in the library is
overwritten (a taken name gets " (2)").
"""

from __future__ import annotations

import re
import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path

from dj_agent.catalogue import parse_title
from dj_agent.importer import _drop_track_number, _free, _inside, tidy_name
from dj_agent.library import AUDIO_EXTENSIONS, _parse_filename
from dj_agent.tagging import embed_cover, prune_backups, read_full_tags, write_tags
from dj_agent.tags import read_bpm_key

# Promo junk download sites add to names: [FREE DOWNLOAD], (Free DL), [OUT NOW]…
_PROMO = re.compile(
    r"\s*[\[(](?:free\s*(?:download|dl)|out\s*now|premiere|exclusive|buy\s*=\s*free)[^\])]*[\])]",
    re.IGNORECASE,
)


class Rejected(Exception):
    """The file failed the quality check (it stays in staging)."""


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", _PROMO.sub("", text or "")).strip()


def suggestion(path: str) -> dict:
    """The editable details for a download: its tags if it has them, else its
    name, with promo junk and a leading track number taken off and the version
    split out of the title."""
    tags = read_full_tags(path)
    if tags.get("artist") and tags.get("title"):
        artist, raw_title = tags["artist"], tags["title"]
    else:
        parsed = _parse_filename(_drop_track_number(_clean(Path(path).stem), set()))
        artist = tags.get("artist") or parsed.artist
        raw_title = tags.get("title") or (
            f"{parsed.title} ({parsed.version})" if parsed.version else parsed.title
        )
    title, version = parse_title(_clean(raw_title))
    title = _without_bpm(title, path)
    return {
        "artist": _clean(artist),
        "title": title,
        "version": version or "",
        "genre": tags.get("genre", ""),
    }


def _without_bpm(title: str, path: str) -> str:
    """A sharer's BPM on the end of a title ("Diamonds 134" in a file tagged
    BPM 134) taken off. Only the file's own BPM, so "Room 101" stays."""
    m = re.match(r"^(.*\S)\s+(\d{2,3})$", title)
    if not m:
        return title
    try:
        bpm = float(read_bpm_key(path)[0] or 0)
    except (TypeError, ValueError, OSError):
        return title
    return m.group(1) if bpm and abs(int(m.group(2)) - bpm) <= 1 else title


def approve(
    path: str,
    *,
    staging: str | Path,
    library: str | Path,
    backups: str | Path,
    artist: str,
    title: str,
    version: str = "",
    genre: str = "",
    album: str = "",
    year: str = "",
    cover: bytes | None = None,
    cover_mime: str = "image/jpeg",
    folder: str = "",
    gate: Callable[[str], tuple[bool, str]],
) -> Path:
    """Tag, rename and move one staging file into the library (`folder` inside
    it). Returns where it went."""
    src, staging, library = Path(path), Path(staging), Path(library)
    if not (_inside(src, staging) and src.is_file() and src.suffix.lower() in AUDIO_EXTENSIONS):
        raise ValueError("not an audio file in your staging folder")
    dest_dir = library / folder
    if not _inside(dest_dir, library):
        raise ValueError("the destination must be inside your library")
    if not artist.strip() or not title.strip():
        raise ValueError("an artist and a title are needed")
    ok, reason = gate(str(src))
    if not ok:
        raise Rejected(reason)

    backups = Path(backups)
    backups.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, _free(backups / src.name))  # untouched copy first

    full_title = f"{title.strip()} ({version.strip()})" if version.strip() else title.strip()
    writes = {"artist": artist.strip(), "title": full_title}
    for key, value in (("genre", genre), ("album", album), ("date", year)):
        if value and value.strip():
            writes[key] = value.strip()
    # Tag a private copy on the destination volume. Until publication the
    # staged file remains byte-for-byte unchanged, even for cross-volume moves.
    dest_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest_dir, prefix=".dj-agent-") as temp:
        draft = Path(temp) / src.name
        shutil.copy2(src, draft)
        write_tags(str(draft), writes)
        if cover:
            embed_cover(str(draft), cover, cover_mime)
        dest = _free(
            dest_dir / tidy_name(artist.strip(), title.strip(), version.strip(), src.suffix)
        )
        # A competing import may have taken the name since _free checked it.
        # Reserve exclusively, then atomically replace only our reservation.
        dest.touch(exist_ok=False)
        try:
            draft.replace(dest)
        except OSError:
            dest.unlink(missing_ok=True)
            raise
    try:
        src.unlink()
    except OSError as exc:
        try:
            dest.unlink()
        except OSError:
            raise ValueError(
                f"Added {dest}, but the staging copy remains. Check both before retrying."
            ) from exc
        raise ValueError(
            "Could not remove the staged file. The library addition was rolled back."
        ) from exc
    prune_backups(backups)
    return dest


_LOSSLESS = {"flac", "wav", "aiff", "aif", "alac"}
_REMIXER = re.compile(
    r"^(.+?)\s+(?:extended\s+)?(?:remix|edit|rework|bootleg|flip|vip|dub)\b", re.IGNORECASE
)


def _credit(f: dict) -> str:
    """Everyone a download credits: its artist, the artist in its file name
    (tags sometimes credit only the remixer), and the remixer of its version."""
    names = [f.get("artist") or "", f.get("name_artist") or ""]
    if m := _REMIXER.match(f.get("version") or ""):
        names.append(m.group(1))
    return ", ".join(n for n in names if n)


def duplicate_groups(rows: list[dict], quality: dict[str, dict] | None = None) -> list[list[dict]]:
    """Downloads that are the same song: same title and version (ignoring case
    and punctuation) with a credited artist in common. Each group is best first:
    genuine lossless, then bigger; a copy the quality check found to be fake
    lossless comes last. Rows need path, format, size_mb, artist, title, version."""
    from dj_agent.match import _version, normalize, same_artists, usable_identity

    quality = quality or {}
    by_song: dict[tuple[str, str], list[dict]] = {}
    for r in rows:
        if usable_identity(r.get("title"), r.get("version")):
            by_song.setdefault((normalize(r["title"]), _version(r.get("version"))), []).append(r)
    groups: list[list[dict]] = []
    for files in by_song.values():
        clusters: list[list[dict]] = []
        for f in files:
            # Any member can become the keeper. Every pair must match directly.
            for cluster in clusters:
                if all(same_artists(_credit(f), _credit(g)) for g in cluster):
                    cluster.append(f)
                    break
            else:
                clusters.append([f])
        groups += [c for c in clusters if len(c) > 1]

    def rank(f: dict) -> tuple:
        lossless = f["format"].lower() in _LOSSLESS
        fake = lossless and bool(quality.get(f["path"], {}).get("suspect"))
        return (fake, not lossless, -(f.get("size_mb") or 0))

    return [sorted(g, key=rank) for g in groups]
