"""The read models behind the desktop app: settings, the library, staging.

Everything here only reads the user's folders; the writes are the app's own
files: config (via `dj_agent.config`), caches, and the local history.
"""

from __future__ import annotations

import contextlib
import json
from pathlib import Path

from dj_agent import tags
from dj_agent.config import DEFAULT_CONFIG_PATH, load_config
from dj_agent.history import History
from dj_agent.keys import parse_bpm, to_camelot
from dj_agent.library import AUDIO_EXTENSIONS, FilesystemLibrary, _parse_filename


def settings_status(*, config_path: str | Path = DEFAULT_CONFIG_PATH) -> dict:
    """What's configured — drives the setup screen."""
    cfg = load_config(config_path)
    return {
        "library_path": cfg.library_path,
        "staging_path": cfg.staging_path,
        "history_enabled": cfg.history_enabled,
        "onboarding_completed": cfg.onboarding_completed,
        "features": cfg.features,
        "preferred_format": cfg.preferred_format,
        "prefer_extended": cfg.prefer_extended,
        "rekordbox_xml": cfg.rekordbox_xml,
    }


def history_for(config_path: str | Path = DEFAULT_CONFIG_PATH) -> History:
    """The local event history, kept next to the config."""
    base = Path(config_path).parent
    return History(base / "history.jsonl", base / "library_snapshot.json")


def _album_cache_path(config_path: str | Path) -> Path:
    return Path(config_path).parent / "albums.json"


def _load_album_cache(config_path: str | Path) -> dict:
    try:
        return json.loads(_album_cache_path(config_path).read_text())
    except Exception:
        return {}


def _file_tags(path: str, mtime: float, cache: dict) -> dict:
    """The file's album, year, BPM and key tags, memoized by (path, mtime) so a full library
    render only opens files that are new or changed since the last load — reading
    tags for every file on every refresh would be too slow. Mutates `cache`."""
    ent = cache.get(path)
    if ent and ent.get("m") == mtime and "k" in ent:
        return ent
    album, year = tags.read_album_year(path)
    bpm, key = tags.read_bpm_key(path)
    ent = {"m": mtime, "a": album, "y": year, "b": parse_bpm(bpm), "k": to_camelot(key)}
    cache[path] = ent
    return ent


def library_view(*, config_path: str | Path = DEFAULT_CONFIG_PATH) -> list[dict]:
    """Every file in the library folder with parsed identity, album/year, format
    and size — the read model behind the Library view."""
    config = load_config(config_path)
    if not config.library_path:
        raise RuntimeError("no library configured — run configure(<library folder>) first")

    root = Path(config.library_path)
    album_cache = _load_album_cache(config_path)  # file album tags, memoized by mtime
    album_cache_size = len(album_cache)
    rows: list[dict] = []
    mtimes: dict[str, float] = {}
    for lt in FilesystemLibrary(config.library_path).owned():
        p = Path(lt.path)
        try:
            st = p.stat()
            size_mb = round(st.st_size / 1_048_576, 1)
            mtime = st.st_mtime
        except OSError:
            size_mb, mtime = None, 0.0
        mtimes[lt.path] = mtime
        sub = str(p.parent.relative_to(root)) if p.parent != root else ""
        ft = _file_tags(lt.path, mtime, album_cache)
        rows.append(
            {
                "artist": lt.track.artist,
                "title": lt.track.title,
                "version": lt.track.version or "",
                "album": ft["a"],
                "year": ft["y"],
                "bpm": ft["b"],  # from tags; estimates are added by the sidecar
                "key": ft["k"],  # Camelot ("8A")
                "format": p.suffix.lower().lstrip("."),
                "size_mb": size_mb,
                "folder": "" if sub == "." else sub,
                "file": p.name,
                "path": lt.path,
            }
        )
    if len(album_cache) != album_cache_size:  # new/changed files were read → persist
        with contextlib.suppress(OSError):
            _album_cache_path(config_path).write_text(json.dumps(album_cache))
    # History is opt-in, and a side record: it must never stop the library loading.
    if config.history_enabled:
        with contextlib.suppress(Exception):
            history_for(config_path).sync_library(
                str(root), [{**r, "mtime": mtimes.get(r["path"])} for r in rows]
            )
    return rows


def staging_view(*, config_path: str | Path = DEFAULT_CONFIG_PATH) -> dict:
    """Audio files currently in the staging folder (incoming downloads), with
    identity parsed from each filename, newest first. Recurses so files inside
    subfolders still show."""
    config = load_config(config_path)
    if not config.staging_path:
        raise RuntimeError("no staging folder configured")
    target = Path(config.staging_path)
    rows: list[dict] = []
    for p in sorted(target.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in AUDIO_EXTENSIONS:
            continue
        parsed = _parse_filename(p.stem)
        try:
            st = p.stat()
            size_mb: float | None = round(st.st_size / (1024 * 1024), 1)
            # Arrival time, not content mtime: downloads often keep the source
            # file's mtime. st_birthtime (macOS creation time) survives a move.
            mtime = getattr(st, "st_birthtime", st.st_mtime)
        except OSError:
            size_mb, mtime = None, 0.0
        rows.append(
            {
                "name": p.name,
                "path": str(p),
                "artist": parsed.artist,
                "title": parsed.title,
                "version": parsed.version,
                "format": p.suffix.lstrip(".").lower(),
                "size_mb": size_mb,
                "mtime": mtime,  # epoch seconds — the UI sorts by this
            }
        )
    rows.sort(key=lambda r: r["mtime"], reverse=True)
    return {"staging": config.staging_path, "count": len(rows), "rows": rows}


_LOSSLESS = {"flac", "wav", "aiff", "aif"}


def duplicates_view(
    *, config_path: str | Path = DEFAULT_CONFIG_PATH, quality: dict[str, dict] | None = None
) -> dict:
    """Groups of library files that are the same cut of a track (same artist,
    title and version, ignoring case, punctuation and "Original Mix"): the same
    song downloaded twice, or an MP3 and a FLAC of it. A remix and its original
    are never grouped. Each group lists the best copy first and suggests keeping
    it: a genuine lossless file, then the larger one; a copy the quality check
    found to be fake lossless is never suggested (`quality`: path → report).
    Read-only: the user decides what to remove."""
    from dj_agent.match import _version, normalize, same_artists

    config = load_config(config_path)
    if not config.library_path:
        raise RuntimeError("no library configured")
    quality = quality or {}
    groups: dict[tuple[str, str, str], list[dict]] = {}
    for lt in FilesystemLibrary(config.library_path).owned():
        p = Path(lt.path)
        try:
            size_mb: float | None = round(p.stat().st_size / 1_048_576, 2)
        except OSError:
            size_mb = None
        fmt = p.suffix.lower().lstrip(".")
        key = (normalize(lt.track.title), _version(lt.track.version))
        groups.setdefault(key, []).append(
            {
                "path": lt.path,
                "file": p.name,
                "format": fmt,
                "size_mb": size_mb,
                "lossless": fmt in _LOSSLESS,
                "fake_lossless": bool(quality.get(lt.path, {}).get("suspect")) and fmt in _LOSSLESS,
                "artist": lt.track.artist,
                "title": lt.track.title,
                "version": lt.track.version or "",
            }
        )

    # Within a song (title + version), the same cut is a shared credited
    # artist: "Illenium, Dabin" and "13 ILLENIUM, Bastille & Dabin" are one.
    clusters: list[list[dict]] = []
    for files in groups.values():
        found: list[list[dict]] = []
        for f in files:
            joined = [c for c in found if any(same_artists(f["artist"], g["artist"]) for g in c)]
            merged = [f] + [g for c in joined for g in c]
            found = [c for c in found if c not in joined] + [merged]
        clusters += found

    out = []
    for files in clusters:
        if len(files) < 2:
            continue
        ranked = sorted(
            files,
            key=lambda f: (f["fake_lossless"], not f["lossless"], -(f["size_mb"] or 0)),
        )
        for i, f in enumerate(ranked):
            f["recommended_keep"] = i == 0
        first = ranked[0]
        out.append(
            {
                "artist": first["artist"],
                "title": first["title"],
                "version": first["version"],
                "count": len(files),
                "files": ranked,
            }
        )
    out.sort(key=lambda g: (-g["count"], g["artist"].lower(), g["title"].lower()))
    return {"count": len(out), "groups": out}
