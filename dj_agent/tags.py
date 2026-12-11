"""Read-only tag access — album/year and embedded album art for the Library view.

Never writes: the app only reads the user's files.
"""

from __future__ import annotations

from pathlib import Path

import mutagen


def read_album_year(path: str) -> tuple[str, str]:
    """(album, year) from the file's tags in one open. Year is the 4-digit prefix
    of the date tag. ("", "") if the file is unreadable or untagged."""
    try:
        audio = mutagen.File(path, easy=True)
    except Exception:
        return "", ""
    if not audio:
        return "", ""
    album = (audio.get("album") or [""])[0] or ""
    date = (audio.get("date") or [""])[0] or ""
    return album, date[:4]


def read_bpm_key(path: str) -> tuple[str | None, str | None]:
    """The BPM and key tags as written (DJ software writes them: ID3 TBPM/TKEY,
    FLAC/Ogg "bpm" and "initialkey"/"key", MP4 tmpo and iTunes "initialkey").
    (None, None) if untagged or unreadable."""
    try:
        audio = mutagen.File(path)
    except Exception:
        return None, None
    tags = getattr(audio, "tags", None)
    if not tags:
        return None, None

    def text(*names: str) -> str | None:
        for name in names:
            try:
                value = tags.get(name)
            except (KeyError, ValueError):
                value = None
            if value is None:
                continue
            value = getattr(value, "text", value)  # ID3 frames keep a list in .text
            if isinstance(value, list):
                value = value[0] if value else None
            if isinstance(value, bytes):  # MP4 freeform
                value = value.decode("utf-8", "replace")
            if value not in (None, ""):
                return str(value).strip()
        return None

    bpm = text("TBPM", "bpm", "BPM", "tmpo")
    key = text("TKEY", "initialkey", "INITIALKEY", "key", "KEY", "----:com.apple.iTunes:initialkey")
    return bpm, key


def _id3_container(path: str):
    """Open a WAV/AIFF through its container class — these keep ID3 in a chunk
    inside the file rather than at byte 0."""
    if Path(path).suffix.lower() == ".wav":
        from mutagen.wave import WAVE

        return WAVE(path)
    from mutagen.aiff import AIFF

    return AIFF(path)


def read_cover(path: str) -> tuple[bytes, str] | None:
    """Extract embedded album art → (bytes, mime), or None if the file has none.
    Handles ID3 (MP3/WAV/AIFF), FLAC and MP4 containers."""
    ext = Path(path).suffix.lower()
    try:
        if ext in (".mp3", ".wav", ".aiff", ".aif"):
            from mutagen.id3 import ID3
            from mutagen.id3 import ID3NoHeaderError as _NoHeader

            if ext == ".mp3":
                try:
                    tags = ID3(path)
                except _NoHeader:
                    return None
            else:  # WAV / AIFF keep ID3 in a container chunk — read it there
                tags = _id3_container(path).tags
                if tags is None:
                    return None
            for frame in tags.getall("APIC"):
                return frame.data, (frame.mime or "image/jpeg")
            return None
        if ext == ".flac":
            from mutagen.flac import FLAC

            pics = FLAC(path).pictures
            if pics:
                return pics[0].data, (pics[0].mime or "image/jpeg")
            return None
        if ext in (".m4a", ".mp4", ".aac"):
            from mutagen.mp4 import MP4, MP4Cover

            covers = MP4(path).get("covr") or []
            if covers:
                c = covers[0]
                mime = "image/png" if c.imageformat == MP4Cover.FORMAT_PNG else "image/jpeg"
                return bytes(c), mime
            return None
    except Exception:
        return None
    return None
