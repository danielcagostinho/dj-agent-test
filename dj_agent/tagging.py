"""Writing tags and cover art into audio files (ported from the full dj-agent
app's tagging module). Used only when the user approves a staging download.

MP3/FLAC/MP4 use mutagen's easy interface; WAV/AIFF keep ID3 frames inside
their container (never prepended, which would corrupt them).
"""

from __future__ import annotations

from pathlib import Path

import mutagen
from mutagen.id3 import ID3, TALB, TCON, TDRC, TIT2, TPE1

_ID3_FRAME = {"artist": TPE1, "title": TIT2, "genre": TCON, "album": TALB, "date": TDRC}


def _id3_container(path: str):
    if Path(path).suffix.lower() == ".wav":
        from mutagen.wave import WAVE

        return WAVE(path)
    from mutagen.aiff import AIFF

    return AIFF(path)


def read_full_tags(path: str) -> dict[str, str]:
    """artist / title / genre / album / date, whichever are present."""
    try:
        audio = mutagen.File(path, easy=True)
    except Exception:
        return {}
    if audio is None or audio.tags is None:
        return {}
    out: dict[str, str] = {}
    if isinstance(audio.tags, ID3):  # WAV / AIFF
        for key, frame in _ID3_FRAME.items():
            found = audio.tags.getall(frame.__name__)
            if found and found[0].text:
                out[key] = str(found[0].text[0])
    else:
        for key in _ID3_FRAME:
            vals = audio.get(key)
            if vals:
                out[key] = str(vals[0])
    return out


def write_tags(path: str, writes: dict[str, str]) -> None:
    """Set tags (keys: artist, title, genre, album, date)."""
    ext = Path(path).suffix.lower()
    if ext in (".wav", ".aiff", ".aif"):
        audio = _id3_container(path)
        if audio.tags is None:
            audio.add_tags()
        for key, value in writes.items():
            frame = _ID3_FRAME.get(key)
            if frame is not None:
                audio.tags.setall(frame.__name__, [frame(encoding=3, text=[value])])
        audio.save()
        return
    audio = mutagen.File(path, easy=True)
    if audio is None:
        raise ValueError(f"not an audio file mutagen can read: {Path(path).name}")
    if audio.tags is None:
        audio.add_tags()
    for key, value in writes.items():
        audio[key] = value
    audio.save()


def embed_cover(path: str, image: bytes, mime: str = "image/jpeg") -> None:
    """Embed album art, replacing any existing cover (ID3 APIC, FLAC picture,
    MP4 covr)."""
    ext = Path(path).suffix.lower()
    if ext in (".mp3", ".wav", ".aiff", ".aif"):
        from mutagen.id3 import APIC, ID3NoHeaderError

        apic = APIC(encoding=3, mime=mime, type=3, desc="Cover", data=image)
        if ext == ".mp3":
            try:
                tags = ID3(path)
            except ID3NoHeaderError:
                tags = ID3()
            tags.delall("APIC")
            tags.add(apic)
            tags.save(path)
        else:
            audio = _id3_container(path)
            if audio.tags is None:
                audio.add_tags()
            audio.tags.delall("APIC")
            audio.tags.add(apic)
            audio.save()
    elif ext == ".flac":
        from mutagen.flac import FLAC, Picture

        audio = FLAC(path)
        audio.clear_pictures()
        pic = Picture()
        pic.type, pic.mime, pic.data = 3, mime, image
        audio.add_picture(pic)
        audio.save()
    elif ext in (".m4a", ".mp4", ".aac", ".alac"):
        from mutagen.mp4 import MP4, MP4Cover

        audio = MP4(path)
        fmt = MP4Cover.FORMAT_PNG if "png" in mime else MP4Cover.FORMAT_JPEG
        audio["covr"] = [MP4Cover(image, imageformat=fmt)]
        audio.save()
    else:
        raise ValueError(f"can't embed album art into {ext} files")


def read_cover(path: str) -> tuple[bytes, str] | None:
    """The embedded cover (bytes, mime), or None."""
    ext = Path(path).suffix.lower()
    try:
        if ext == ".mp3":
            for frame in ID3(path).getall("APIC"):
                return frame.data, frame.mime or "image/jpeg"
        elif ext in (".wav", ".aiff", ".aif"):
            tags = _id3_container(path).tags
            for frame in tags.getall("APIC") if tags else []:
                return frame.data, frame.mime or "image/jpeg"
        elif ext == ".flac":
            from mutagen.flac import FLAC

            pics = FLAC(path).pictures
            if pics:
                return pics[0].data, pics[0].mime or "image/jpeg"
        elif ext in (".m4a", ".mp4", ".aac", ".alac"):
            from mutagen.mp4 import MP4

            covers = MP4(path).get("covr") or []
            if covers:
                return bytes(covers[0]), "image/jpeg"
    except Exception:
        return None
    return None


def prune_backups(folder: str | Path, keep: int = 500) -> int:
    """Keep the newest `keep` backups; delete older ones."""
    d = Path(folder)
    if not d.is_dir():
        return 0
    files = sorted((f for f in d.iterdir() if f.is_file()), key=lambda f: f.stat().st_mtime)
    old = files[: max(0, len(files) - keep)]
    for f in old:
        f.unlink()
    return len(old)
