"""Local HTTP sidecar over the dj_agent core, for the desktop (Electron) app.

A thin FastAPI layer: every endpoint delegates to `dj_agent` and returns JSON.
The Electron shell spawns this on a loopback port and the React frontend calls
it; nothing here listens on a public interface.

Run standalone:  ./.venv/bin/python -m api.server --port 8766
"""

from __future__ import annotations

import argparse
import contextlib
import hmac
import os
import threading
import time
from collections.abc import Callable
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel

from api import sets_routes, shared, wishlist_routes
from api import soulseek_routes as sk
from dj_agent import account as account_mod
from dj_agent import app as dj
from dj_agent import importer, quality, tags
from dj_agent import staging as staging_mod
from dj_agent.analysis import AnalysisCache, AnalysisScanner
from dj_agent.catalogue import CatalogueError, RateLimited
from dj_agent.config import (
    DEFAULT_CONFIG_PATH,
    Config,
    complete_onboarding_steps,
    configure,
    configure_staging,
    load_config,
    set_download_prefs,
    set_feature,
    set_history,
    set_rekordbox_crate,
    set_rekordbox_cues,
    set_rekordbox_missing,
    set_rekordbox_set,
    set_rekordbox_xml,
)
from dj_agent.covers import CoverCache
from dj_agent.covers import prefetch as prefetch_covers
from dj_agent.cues import CueCache, clean_prefs, is_acapella, place
from dj_agent.library import (
    FilesystemLibrary,
    _parse_filename,
    count_audio_files,
    folder_fingerprint,
)
from dj_agent.match import LibraryIndex
from dj_agent.metadata import MetadataScanner, MetadataStore, lookup
from dj_agent.musicbrainz import MusicBrainz
from dj_agent.quality import QualityCache, QualityScanner
from dj_agent.rekordbox import (
    RekordboxCollection,
    _rb_name,
    build_import_xml,
    read_collection,
    write_silence,
)
from dj_agent.remixes import find_remixes, shorter_cuts
from dj_agent.stores import ItunesStore
from dj_agent.updates import UpdateChecker, is_newer

# No interactive docs (/docs, /redoc, /openapi.json): they'd map the API for
# anything that reaches it.
api = FastAPI(title="dj-agent", version="0.1.0", docs_url=None, redoc_url=None, openapi_url=None)

# Electron generates a secret per launch, passes it to this process in the
# environment and to its own window via the preload; every request must carry it
# (header, or ?token= for <audio>/<img> URLs). Unset → no token required (tests,
# running the sidecar by hand).
TOKEN_ENV = "DJ_AGENT_API_TOKEN"
TOKEN_HEADER = "X-DJ-Agent-Token"
# DNS rebinding reaches 127.0.0.1 under an attacker's hostname — only answer to ours.
ALLOWED_HOSTS = {"127.0.0.1", "localhost"}


# Middleware registered before CORS sits inside it, so CORS stays the outer layer:
# it answers preflights itself and every refusal below keeps its CORS headers.
# Starlette runs the last-registered first: host check → token.
@api.middleware("http")
async def require_launch_token(request: Request, call_next):
    expected = os.environ.get(TOKEN_ENV)
    if expected:
        supplied = request.headers.get(TOKEN_HEADER) or request.query_params.get("token") or ""
        if not hmac.compare_digest(supplied.encode(), expected.encode()):
            return JSONResponse({"detail": "missing or invalid token"}, status_code=401)
    return await call_next(request)


@api.middleware("http")
async def require_loopback_host(request: Request, call_next):
    host = request.headers.get("host", "").rsplit(":", 1)[0].strip("[]").lower()
    if host not in ALLOWED_HOSTS:
        return JSONResponse({"detail": "invalid host"}, status_code=400)
    return await call_next(request)


# The renderer runs from a file:// origin (packaged) or the Vite dev server
# (http://localhost:5173). Loopback only — this never faces the network.
api.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(http://(localhost|127\.0\.0\.1):\d+|file://.*)$",
    allow_methods=["*"],
    allow_headers=["*"],
)


@api.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@api.get("/api/settings")
def settings() -> dict:
    return dj.settings_status()


class FoldersIn(BaseModel):
    library_path: str | None = None
    staging_path: str | None = None


@api.put("/api/settings/folders")
def settings_folders(folders: FoldersIn) -> dict:
    try:
        if folders.library_path:
            configure(folders.library_path)
        if folders.staging_path:
            configure_staging(folders.staging_path)
    except NotADirectoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return dj.settings_status()


class HistoryIn(BaseModel):
    enabled: bool


@api.put("/api/settings/history")
def settings_history(choice: HistoryIn) -> dict:
    """Opt in to (or out of) the local history."""
    set_history(choice.enabled)
    return dj.settings_status()


class DownloadPrefsIn(BaseModel):
    format: Literal["lossless", "flac", "wav", "aiff", "mp3"] | None = None
    extended: bool | None = None


@api.put("/api/settings/downloads")
def settings_downloads(req: DownloadPrefsIn) -> dict:
    """The format Find on Soulseek puts first, and Extended Mixes first or not."""
    set_download_prefs(format=req.format, extended=req.extended)
    return dj.settings_status()


class RekordboxIn(BaseModel):
    path: str | None = None


@api.put("/api/settings/rekordbox")
def settings_rekordbox(req: RekordboxIn) -> dict:
    """Where Rekordbox's exported collection XML is (checked first), or None."""
    if req.path:
        try:
            read_collection(req.path)
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail="That isn't a Rekordbox collection export (File → Export Collection in xml format).",
            ) from exc
    set_rekordbox_xml(req.path)
    return dj.settings_status()


class OnboardingIn(BaseModel):
    completed: list[str]


@api.post("/api/settings/onboarding")
def settings_onboarding(progress: OnboardingIn) -> dict:
    """Mark onboarding steps as done, so a later version shows only new ones."""
    complete_onboarding_steps(progress.completed)
    return dj.settings_status()


update_checker = UpdateChecker()


@api.get("/api/update")
def update(current: str) -> dict:
    """Whether a newer release than `current` is out, and where to get it."""
    latest = update_checker.latest()
    if not latest:
        return {"available": False}
    return {
        "available": is_newer(latest["version"], current),
        "version": latest["version"],
        "url": latest["url"],
    }


@api.get("/api/folder-preview")
def folder_preview(path: str) -> dict:
    """How many tracks a folder holds, so setup can show it before saving. Reads
    only file names; returns a count, never the names themselves."""
    try:
        return {"tracks": count_audio_files(path)}
    except NotADirectoryError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@api.get("/api/library")
def library() -> dict:
    """The library read model. Returns configured=False (not an error) when no
    library folder is set yet."""
    try:
        rows = dj.library_view()
    except RuntimeError:
        return {"configured": False, "total": 0, "rows": []}
    _with_estimates(rows)
    rb, _ = _rekordbox()
    if rb is not None:
        for row in rows:
            if row.get("path"):
                row["rekordbox"] = rb.status(row["path"])
    return {"configured": True, "total": len(rows), "rows": rows}


# The user's Rekordbox export, read again only when the file changes.
_rekordbox_read: tuple[str, float, RekordboxCollection | None, str | None] | None = None


def _rekordbox_mtime(path: str) -> float:
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def _rekordbox() -> tuple[RekordboxCollection | None, str | None]:
    """The exported collection (None if not chosen or unreadable), and why it
    couldn't be read."""
    global _rekordbox_read
    path = load_config().rekordbox_xml
    if not path:
        return None, None
    mtime = _rekordbox_mtime(path)
    if _rekordbox_read and _rekordbox_read[:2] == (path, mtime):
        return _rekordbox_read[2], _rekordbox_read[3]
    try:
        rb, error = read_collection(path), None
    except ValueError as exc:
        rb, error = None, str(exc)
    _rekordbox_read = (path, mtime, rb, error)
    return rb, error


@api.get("/api/rekordbox")
def rekordbox_status() -> dict:
    """The chosen export: when it was made, how many tracks, which of them
    point at files that are gone. And the app's playlists for Rekordbox."""
    cfg = load_config()
    out: dict = {"path": cfg.rekordbox_xml, "import": _rekordbox_import_state(cfg)}
    if not cfg.rekordbox_xml:
        return out
    rb, error = _rekordbox()
    return {
        **out,
        "exported_at": _rekordbox_mtime(cfg.rekordbox_xml),
        "tracks": rb.tracks if rb else 0,
        # Not the placeholders for tracks not downloaded yet (never files).
        "missing": [p for p in rb.missing() if not _inside_dir(p, REKORDBOX_MISSING_DIR)][:500]
        if rb
        else [],
        "error": error,
    }


# Playlists for Rekordbox to import: "Not in Rekordbox" (from the export) and
# each set sent to it (its owned tracks), in one file of the app's own, which
# Rekordbox shows under "rekordbox xml" once chosen in its preferences. Written
# when the user asks (and when a set is sent); never Rekordbox's own files.
REKORDBOX_IMPORT_PATH = Path(DEFAULT_CONFIG_PATH).parent / "rekordbox-import.xml"
NOT_IN_REKORDBOX = "Not in Rekordbox"
# Where placeholders for tracks not downloaded yet point: never made.
REKORDBOX_MISSING_DIR = Path(DEFAULT_CONFIG_PATH).parent / "rekordbox-missing"


def _rekordbox_import_state(cfg) -> dict:
    path = Path(REKORDBOX_IMPORT_PATH)
    return {
        "path": str(path),
        "written_at": _rekordbox_mtime(str(path)) or None,
        "sets": list(cfg.rekordbox_sets),
        "crates": list(cfg.rekordbox_crates),
        "missing": cfg.rekordbox_missing,
        "cues": clean_prefs(cfg.rekordbox_cues),
        "cue_scan": {"running": cue_scanner.running, **cue_scanner.progress},
    }


def _write_rekordbox_import(
    *,
    selection: tuple[str, str, bool] | None = None,
    missing: bool | None = None,
    cues: dict | None = None,
) -> dict:
    # Serialize the entire read/build/publish operation with background cue refreshes.
    with _import_lock:
        cfg = load_config()
        persist = None
        if selection:
            kind, key, on = selection
            field = "rekordbox_sets" if kind == "set" else "rekordbox_crates"
            setter = set_rekordbox_set if kind == "set" else set_rekordbox_crate
            ids = [i for i in getattr(cfg, field) if i != key]
            if on:
                ids.append(key)
            cfg = replace(cfg, **{field: ids})
            persist = partial(setter, key, on)
        elif missing is not None:
            cfg = replace(cfg, rekordbox_missing=missing)
            persist = partial(set_rekordbox_missing, missing)
        elif cues is not None:
            cfg = replace(cfg, rekordbox_cues=cues)
            persist = partial(set_rekordbox_cues, cues)

        return _publish_rekordbox(cfg, persist)


def _publish_rekordbox(cfg: Config, persist: Callable | None) -> dict:
    if not cfg.library_path or not Path(cfg.library_path).is_dir():
        raise HTTPException(status_code=400, detail="choose a library folder first")
    rows = dj.library_view()
    playlists: list[tuple[str, list[dict]]] = []
    rb, _ = _rekordbox()
    if rb is not None:
        playlists.append(
            (NOT_IN_REKORDBOX, [r for r in rows if r.get("path") and rb.status(r["path"]) == "out"])
        )
    index = LibraryIndex(rows)
    by_id = {s["id"]: s for s in shared.sets.all()}
    missing_dir = Path(REKORDBOX_MISSING_DIR) if cfg.rekordbox_missing else None
    layout: list = [p[0] for p in playlists]

    set_names: dict[str, str] = {}
    used = {_rb_name(NOT_IN_REKORDBOX).casefold()}

    def unique_name(title: str) -> str:
        name = title
        n = 1
        while _rb_name(name).casefold() in used:
            n += 1
            name = f"{title} ({n})"
        used.add(_rb_name(name).casefold())
        return name

    def set_playlist(s: dict) -> str:
        if s["id"] not in set_names:
            name = unique_name(s["title"])
            set_names[s["id"]] = name
            rows_ = sets_routes.owned_rows(s.get("tracklist") or [], index, missing_dir=missing_dir)
            playlists.append((name, rows_))
        return set_names[s["id"]]

    # A crate: a folder of its all-tracks playlist (its sets' tracks you
    # have, oldest set first, each once, no placeholders) and each set's.
    crates = {c["id"]: c for c in shared.sets.crates()}
    in_folders: set[str] = set()
    folders = []
    for crate_id in cfg.rekordbox_crates:
        crate = crates.get(crate_id)
        if not crate:
            continue
        members = sorted(
            (s for s in by_id.values() if crate_id in (s.get("crates") or [])),
            key=lambda s: s.get("added_at") or 0,
        )
        seen: set[str] = set()
        tracks = []
        for s in members:
            for r in sets_routes.owned_rows(s.get("tracklist") or [], index):
                if r["path"] not in seen:
                    seen.add(r["path"])
                    tracks.append(r)
        everything = unique_name(f"{crate['name']} (all tracks)")
        playlists.append((everything, tracks))
        folders.append((crate["name"], [everything, *(set_playlist(s) for s in members)]))
        in_folders |= {s["id"] for s in members}
    # Sets sent on their own, unless a sent crate's folder has them.
    for set_id in cfg.rekordbox_sets:
        s = by_id.get(set_id)
        if s and set_id not in in_folders:
            layout.append(set_playlist(s))
    layout += folders
    cued = _with_cues(playlists, rb, cfg)
    wanted = {Path(t["path"]) for _, tracks in playlists for t in tracks if t.get("missing")}
    path = Path(REKORDBOX_IMPORT_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    previous = path.read_bytes() if persist and path.exists() else None
    tmp = path.with_suffix(".tmp")
    try:
        tmp.write_text(build_import_xml(playlists, layout), encoding="utf-8")
        _sync_placeholders(wanted, prune=False)
        tmp.replace(path)
        if persist:
            try:
                persist()
            except Exception:
                if previous is None:
                    path.unlink(missing_ok=True)
                else:
                    tmp.write_bytes(previous)
                    tmp.replace(path)
                raise
    finally:
        tmp.unlink(missing_ok=True)
    # Only prune after the new XML and preferences have both committed.
    with contextlib.suppress(OSError):
        _sync_placeholders(wanted, prune=True)
    return {
        **_rekordbox_import_state(cfg),
        "set_names": set_names,
        "cued": cued,
        "playlists": [
            {
                "name": name,
                # Entries: each track once, each gap where it is.
                "tracks": len({t["path"] for t in tracks if not t.get("missing")})
                + sum(1 for t in tracks if t.get("missing")),
                "missing": sum(1 for t in tracks if t.get("missing") == "track"),
                "ids": sum(1 for t in tracks if t.get("missing") == "id"),
                "cued": len({t["path"] for t in tracks if t.get("cues")}),
            }
            for name, tracks in playlists
        ],
    }


# Cue points for tracks new to Rekordbox (dj_agent/cues.py): found in the
# background, one file at a time, kept in the app's cues.json; the import file
# is written again when they're all in.
cue_cache = CueCache()
_import_lock = threading.Lock()
cue_scanner = AnalysisScanner()


def _with_cues(playlists: list[tuple[str, list[dict]]], rb, cfg) -> int:
    """Give each track Rekordbox doesn't have yet its cues (as the user chose
    them), and start finding them for the ones not analysed. How many tracks
    got cues."""
    prefs = clean_prefs(cfg.rekordbox_cues)
    if not prefs["on"]:
        return 0
    rows = [
        t
        for _, tracks in playlists
        for t in tracks
        if t.get("path")
        and not t.get("missing")
        # An acapella has no beat to cue.
        and not is_acapella(" ".join(str(t.get(k) or "") for k in ("title", "version", "path")))
        and (rb is None or rb.status(t["path"]) == "out")
    ]
    _with_estimates(rows)
    todo: list[str] = []
    cued: set[str] = set()
    for t in rows:
        path = t["path"]
        if not cue_cache.known(path):
            if t.get("bpm"):
                cue_cache.hints[path] = float(t["bpm"])
            todo.append(path)
            continue
        found = cue_cache.get(path)
        if found:
            t["cues"] = place(found, prefs)
            t["seconds"] = found.seconds
            t["bpm"] = t.get("bpm") or found.bpm
            cued.add(path)
    if todo and not cue_scanner.running:
        cue_scanner.start(list(dict.fromkeys(todo)), cue_cache, done=_rewrite_quietly)
    return len(cued)


def _rewrite_quietly() -> None:
    """The import file again, now the cues are in (from the background)."""
    with contextlib.suppress(Exception):
        _write_rekordbox_import()


def _sync_placeholders(wanted: set[Path], *, prune: bool) -> None:
    """The silent files placeholders point at, in the app's own folder: made
    if missing, and ones no playlist uses any more removed."""
    folder = Path(REKORDBOX_MISSING_DIR)
    for p in wanted:
        if _inside_dir(str(p), folder) and not p.exists():
            write_silence(p)
    if prune and folder.is_dir():
        for p in folder.rglob("*.wav"):
            if p not in wanted:
                p.unlink(missing_ok=True)


def _inside_dir(path: str, folder: str | Path) -> bool:
    return Path(path).is_relative_to(Path(folder))


class RekordboxMissingIn(BaseModel):
    on: bool


@api.put("/api/settings/rekordbox/missing")
def settings_rekordbox_missing(req: RekordboxMissingIn) -> dict:
    """Sent sets keep the tracks the user doesn't have yet (placeholders), or
    leave them out; the file is written again."""
    return _write_rekordbox_import(missing=req.on)


@api.put("/api/settings/rekordbox/cues")
def settings_rekordbox_cues(prefs: dict) -> dict:
    """Which cue points go on tracks new to Rekordbox, and their colours; the
    file is written again."""
    return _write_rekordbox_import(cues=clean_prefs(prefs))


@api.post("/api/rekordbox/import")
def rekordbox_import() -> dict:
    """Write (again) the playlists file for Rekordbox to import."""
    return _write_rekordbox_import()


class RekordboxSetIn(BaseModel):
    on: bool


@api.put("/api/rekordbox/sets/{set_id}")
def rekordbox_set(set_id: str, req: RekordboxSetIn) -> dict:
    """Send a saved set to Rekordbox as a playlist (or stop), and write the file."""
    if req.on and not any(s["id"] == set_id for s in shared.sets.all()):
        raise HTTPException(status_code=404, detail="no such set")
    return _write_rekordbox_import(selection=("set", set_id, req.on))


@api.put("/api/rekordbox/crates/{crate_id}")
def rekordbox_crate(crate_id: str, req: RekordboxSetIn) -> dict:
    """Send a crate to Rekordbox as one playlist (or stop), and write the file."""
    if req.on and not any(c["id"] == crate_id for c in shared.sets.crates()):
        raise HTTPException(status_code=404, detail="no such crate")
    return _write_rekordbox_import(selection=("crate", crate_id, req.on))


# Buy on iTunes (a click in a track's Buy menu): the iTunes Store page Apple's
# public search finds, else Apple's search. (Beatport is a plain search link.)
itunes = ItunesStore()


@api.get("/api/stores/itunes")
def itunes_link(artist: str, title: str, version: str = "", country: str = "") -> dict:
    return itunes.find(artist, title, version, country=country)


# BPM and key: tags first; else estimated from the audio (dj_agent/analysis.py),
# in the background, one file at a time, kept in the app's analysis.json.
analysis = AnalysisCache()
analysis_scanner = AnalysisScanner()


def _with_estimates(rows: list[dict]) -> None:
    """Fill missing BPM/key from estimates (listed in "estimated"), and start
    analysing the files that have neither a tag nor an estimate yet."""
    todo = []
    for row in rows:
        missing = [f for f in ("bpm", "key") if row.get(f) is None]
        if not missing or not row.get("path"):
            continue
        found = analysis.get(row["path"])
        if found is None:
            todo.append(row["path"])
            continue
        filled = [f for f in missing if found.get(f) is not None]
        for f in filled:
            row[f] = found[f]
        if filled:
            row["estimated"] = filled
    if todo and not analysis_scanner.running:
        analysis_scanner.start(todo, analysis)


@api.get("/api/library/analysis")
def library_analysis() -> dict:
    """How far the background BPM/key analysis has got."""
    return {"running": analysis_scanner.running, **analysis_scanner.progress}


@api.get("/api/folders/changes")
def folder_changes() -> dict:
    """A fingerprint of each configured folder. The window polls this and reloads
    the Library or Staging view only when its folder's fingerprint changes."""
    cfg = load_config()
    # A new Rekordbox export changes which tracks it's missing: reload too.
    rb = f":{_rekordbox_mtime(cfg.rekordbox_xml)}" if cfg.rekordbox_xml else ""
    return {
        "library": f"{folder_fingerprint(cfg.library_path)}{rb}" if cfg.library_path else None,
        # Also changes when a file is marked as from Soulseek (its tag in Staging).
        "staging": (
            f"{folder_fingerprint(cfg.staging_path)}:{sk.soulseek_arrivals.version}"
            if cfg.staging_path
            else None
        ),
    }


@api.get("/api/library/duplicates")
def library_duplicates() -> dict:
    """The same cut of a track more than once in the library, best copy first.
    Read-only: suggestions for the user, nothing is removed."""
    try:
        files = [t.path for t in FilesystemLibrary(load_config().library_path).owned()]
        return {
            "configured": True,
            **dj.duplicates_view(quality=quality_cache.known(files)),
        }
    except (RuntimeError, TypeError):
        return {"configured": False, "count": 0, "groups": []}


@api.get("/api/staging")
def staging() -> dict:
    """Files currently in the staging folder (incoming downloads), with parsed
    identity."""
    try:
        view = dj.staging_view()
    except RuntimeError as exc:
        return {"configured": False, "error": str(exc), "count": 0, "rows": []}
    rows = view.get("rows") or []
    # Came in from Soulseek (the app moved it in): when.
    for row in rows:
        row["soulseek_at"] = sk.soulseek_arrivals.when(row["path"])
    # Copies of the same song (grouped, best first) and ones the library has,
    # judged on the cleaned details (tags, else the name) the editor starts from.
    idx = shared.library_index()
    ident = []
    for row in rows:
        with contextlib.suppress(Exception):
            d = staging_mod.suggestion(row["path"])
            ident.append({**row, **d, "name_artist": row.get("artist") or ""})
            row["in_library"] = bool(idx and d["title"] and idx.owns(d))
            continue
        row["in_library"] = False
    groups = staging_mod.duplicate_groups(ident, quality_cache.known([r["path"] for r in rows]))
    where = {f["path"]: (n, i == 0) for n, g in enumerate(groups) for i, f in enumerate(g)}
    for row in rows:
        n, best = where.get(row["path"], (None, False))
        row["dup_group"], row["dup_best"] = n, best
    return {"configured": True, **view}


def _within_configured_folders(path: str) -> bool:
    """Guard: only serve files under the configured library or staging folder
    (or the folder being imported from, to compare files before copying)."""
    cfg = load_config()
    target = Path(path).resolve()
    for base in (cfg.library_path, cfg.staging_path, import_source["path"]):
        if base and (target == Path(base).resolve() or Path(base).resolve() in target.parents):
            return True
    return False


# ---- Quality check ---------------------------------------------------------------
# Spectral cutoff: is a file really lossless / 320, or a transcode? Read-only.

quality_cache = QualityCache()
quality_scanner = QualityScanner()


def _audio_files() -> list[str]:
    cfg = load_config()
    out = []
    for base in (cfg.library_path, cfg.staging_path):
        if base and Path(base).is_dir():
            out += [t.path for t in FilesystemLibrary(base).owned()]
    return out


@api.get("/api/quality")
def quality_one(path: str) -> dict:
    """One file's quality report and spectrogram (library/staging files only)."""
    if not _within_configured_folders(path) or not Path(path).is_file():
        raise HTTPException(status_code=403, detail="not a file in your folders")
    report = quality_cache.report(path)
    try:
        st = Path(path).stat()
        spec = quality.cached_spectrogram(path, f"{st.st_size}:{st.st_mtime_ns}")
    except Exception:  # can't be decoded: the report says so
        spec = None
    return {"report": report, "spectrogram": spec}


@api.post("/api/quality/scan")
def quality_scan() -> dict:
    """Check every library and staging file in the background (known ones skipped)."""
    quality_scanner.start(_audio_files(), quality_cache)
    return {"running": quality_scanner.running, **quality_scanner.progress}


@api.post("/api/quality/scan/stop")
def quality_scan_stop() -> dict:
    quality_scanner.stop()
    return {"running": False}


@api.get("/api/quality/results")
def quality_results() -> dict:
    """Saved reports for the library and staging files, and the scan's progress."""
    return {
        "running": quality_scanner.running,
        **quality_scanner.progress,
        "reports": quality_cache.known(_audio_files()),
    }


# ---- Deezer cover art ------------------------------------------------------------
# The window's Deezer cover requests are redirected here by main.cjs: fetched
# gently (Deezer refuses bursts), kept on disk.

covers = CoverCache()


@api.get("/api/cover")
def cover(u: str) -> Response:
    try:
        data = covers.get(u)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="not a Deezer cover") from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Deezer didn't send the cover") from exc
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "max-age=604800"})


def _known_covers() -> list[str | None]:
    """Deezer covers the app already knows: the wishlist's and the library's
    metadata matches."""
    urls = [i.get("image") for i in shared.wishlist.all()]
    urls += [(e.get("spotify") or {}).get("image") for e in metadata_store.all().values()]
    return urls


def _prefetch_covers(stop: threading.Event) -> None:
    """Shortly after launch, then every 30 minutes, save known covers ahead."""
    wait = 10.0
    while not stop.wait(wait):
        with contextlib.suppress(Exception):
            prefetch_covers(covers, _known_covers())
        wait = 1800.0


_covers_stop = threading.Event()


@api.on_event("startup")
def _covers_startup() -> None:
    threading.Thread(target=_prefetch_covers, args=(_covers_stop,), daemon=True).start()


@api.on_event("shutdown")
def _covers_shutdown() -> None:
    _covers_stop.set()


# ---- Feature flags -------------------------------------------------------------------


class FeatureIn(BaseModel):
    name: str
    on: bool


@api.put("/api/settings/features")
def settings_features(req: FeatureIn) -> dict:
    """Turn a feature flag (Settings → Experimental) on or off."""
    try:
        set_feature(req.name, req.on)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if req.name == "soulseek":
        threading.Thread(target=sk.start_slskd, daemon=True).start()
    return dj.settings_status()


# ---- Soulseek (feature flag "soulseek"): api/soulseek_routes.py --------------------

api.include_router(sk.router)
sk.wishes = lambda: shared.wishlist.all()


@api.on_event("startup")
def _soulseek_startup() -> None:
    sk.start_background()


@api.on_event("shutdown")
def _soulseek_shutdown() -> None:
    sk.stop_background()


# ---- Staging: check, tag and approve a download (the full app's way) ---------------
# Approve writes the edited details into the file's tags (cover too), renames it
# to the convention and moves it into the library, after a quality check and a
# backup copy (dj_agent/staging.py). A file that fails the check stays put.

staging_backups = Path(DEFAULT_CONFIG_PATH).parent / "backups"


def _in_staging(path: str) -> bool:
    cfg = load_config()
    if not cfg.staging_path:
        return False
    try:
        return Path(path).resolve().is_relative_to(Path(cfg.staging_path).resolve())
    except OSError:
        return False


def _quality_gate(path: str) -> tuple[bool, str]:
    """The old app's gate: refuse files that won't decode or are low quality
    (~128 kbps or worse); everything else goes in."""
    report = quality_cache.report(path)
    verdict = report.get("verdict")
    if verdict == "unreadable":
        return False, "it can't be read as audio"
    if verdict == "low":
        return False, f"low quality (cut off at {report.get('cutoff_khz')} kHz, ~128 kbps or worse)"
    return True, ""


@api.get("/api/staging/suggestion")
def staging_suggestion_route(path: str) -> dict:
    """A download's details to start from: its tags, else its name, cleaned."""
    if not _in_staging(path):
        raise HTTPException(status_code=403, detail="not a file in your staging folder")
    return staging_mod.suggestion(path)


@api.get("/api/staging/match")
def staging_match(artist: str, title: str, version: str = "") -> dict:
    """The track on Deezer (the exact cut, else the original) with its
    release's label, year and genres, for the Staging editor."""
    entry = lookup(
        {"artist": artist, "title": title, "version": version}, shared.catalogue.search_tracks
    )
    match = entry["spotify"]
    release = {}
    if match and match.get("album_id"):
        with contextlib.suppress(Exception):
            release = shared.catalogue.album(match["album_id"])
    return {
        "match": match,
        "kind": entry["match"],
        "label": release.get("label"),
        "year": (release.get("release_date") or match.get("release_date") or "")[:4]
        if match
        else "",
        "genres": release.get("genres") or [],
    }


class StagingApproveIn(BaseModel):
    path: str
    artist: str
    title: str
    version: str = ""
    genre: str = ""
    album: str = ""
    year: str = ""
    folder: str = ""
    # The Deezer match the user accepted: its cover is embedded, and it's saved
    # as the file's confirmed metadata.
    match: dict | None = None
    match_kind: str = "exact"


def _cover_for(match: dict | None) -> bytes | None:
    """The accepted Deezer match's cover, to embed (none is fine)."""
    image = (match or {}).get("image")
    if image:
        with contextlib.suppress(Exception):  # e.g. Deezer refusing
            return covers.get(image)
    return None


def _save_accepted_match(dest: Path, req: StagingApproveIn) -> None:
    """The Deezer match the user accepted becomes the file's confirmed
    metadata, as if a metadata scan had found it and the user confirmed it."""
    if not req.match:
        return
    metadata_store.put(
        dest.relative_to(Path(load_config().library_path)).as_posix(),
        {
            "artist": req.artist,
            "title": req.title,
            "version": req.version,
            "status": "confirmed",
            "match": "original" if req.match_kind == "original" else "exact",
            "spotify": req.match,
            "candidates": [req.match],
        },
    )


@api.post("/api/staging/approve")
def staging_approve(req: StagingApproveIn) -> dict:
    cfg = load_config()
    if not cfg.library_path or not cfg.staging_path:
        raise HTTPException(status_code=400, detail="choose your Library and Staging folders first")
    cover = _cover_for(req.match)
    try:
        dest = staging_mod.approve(
            req.path,
            staging=cfg.staging_path,
            library=cfg.library_path,
            backups=staging_backups,
            artist=req.artist,
            title=req.title,
            version=req.version,
            genre=req.genre,
            album=req.album,
            year=req.year,
            cover=cover,
            folder=req.folder,
            gate=_quality_gate,
        )
    except staging_mod.Rejected as exc:
        raise HTTPException(
            status_code=422, detail=f"Not added: {exc}. It's still in Staging."
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _save_accepted_match(dest, req)
    # A download the Downloads panel follows: it's in the library now.
    sk.download_log.approved(req.path, str(dest), time.time())
    return {"to": str(dest), "name": dest.name}


# ---- Import from another folder ------------------------------------------------------
# The one way the app writes into the user's music: copying files in (never
# moving, never overwriting). The folder being imported from is remembered so
# only its files can be copied, and checked to compare.

import_source: dict = {"path": None}


class ImportPreviewIn(BaseModel):
    source: str


@api.post("/api/import/preview")
def import_preview(req: ImportPreviewIn) -> dict:
    """The audio files in a folder, how each is read, its tidy name, and what
    the library already has of each; plus the library's folders to copy into."""
    cfg = load_config()
    if not cfg.library_path or not Path(cfg.library_path).is_dir():
        raise HTTPException(status_code=400, detail="choose a library folder first")
    source = Path(req.source)
    if not source.is_dir():
        raise HTTPException(status_code=400, detail="that folder doesn't exist")
    library = Path(cfg.library_path)
    if source.resolve() == library.resolve() or library.resolve() in source.resolve().parents:
        raise HTTPException(status_code=400, detail="that folder is already in your library")
    import_source["path"] = str(source)
    folders = sorted(
        {""}
        | {
            p.relative_to(library).as_posix()
            for p in library.rglob("*")
            if p.is_dir() and not p.name.startswith(".")
        }
    )
    return {"source": str(source), "items": importer.preview(source, library), "folders": folders}


class ImportPickIn(BaseModel):
    path: str
    rename: str | None = None
    # The Spotify track the user accepted for it: saved as its metadata
    # ("original": Spotify only has the original of this file's cut).
    spotify: dict | None = None
    spotify_match: str = "exact"


class ImportCopyIn(BaseModel):
    items: list[ImportPickIn]
    folder: str = ""


@api.post("/api/import/copy")
def import_copy(req: ImportCopyIn) -> dict:
    """Copy the picked files from the previewed folder into the library."""
    cfg = load_config()
    if not cfg.library_path or not import_source["path"]:
        raise HTTPException(status_code=400, detail="preview a folder first")
    try:
        copied = importer.copy_into_library(
            [i.model_dump() for i in req.items],
            source=import_source["path"],
            library=cfg.library_path,
            folder=req.folder,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # Accepted Spotify details become the new file's confirmed metadata (album,
    # year, label…), as if a metadata scan had found and the user confirmed it.
    library = Path(cfg.library_path)
    for item, c in zip(req.items, copied, strict=True):
        if not item.spotify:
            continue
        sp = item.spotify
        metadata_store.put(
            Path(c["to"]).relative_to(library).as_posix(),
            {
                "artist": sp.get("artist") or "",
                "title": sp.get("title") or "",
                "version": sp.get("version") or "",
                "status": "confirmed",
                "match": "original" if item.spotify_match == "original" else "exact",
                "spotify": sp,
                "candidates": [sp],
            },
        )
    return {"copied": copied}


@api.get("/api/import/suggestion")
def import_suggestion(path: str) -> dict:
    """A file's details to review, from its tags or name (like Staging's), for
    a file in the folder being imported from."""
    src = import_source["path"]
    if not src or not Path(path).is_file() or not importer._inside(Path(path), Path(src)):
        raise HTTPException(status_code=403, detail="not a file in the folder being imported")
    return staging_mod.suggestion(path)


@api.post("/api/import/approve")
def import_approve(req: StagingApproveIn) -> dict:
    """Copy one reviewed file into the library with the checked details written
    into the copy's tags (and the cover). The original is left as it was."""
    cfg = load_config()
    if not cfg.library_path or not import_source["path"]:
        raise HTTPException(status_code=400, detail="preview a folder first")
    try:
        dest = importer.approve_copy(
            req.path,
            source=import_source["path"],
            library=cfg.library_path,
            artist=req.artist,
            title=req.title,
            version=req.version,
            genre=req.genre,
            album=req.album,
            year=req.year,
            cover=_cover_for(req.match),
            folder=req.folder,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _save_accepted_match(dest, req)
    return {"to": str(dest), "name": dest.name}


def record_play(track: dict) -> None:
    dj.history_for().record_play(track)


class PlayedIn(BaseModel):
    path: str


@api.post("/api/history/played", status_code=204)
def history_played(played: PlayedIn) -> Response:
    """Record a play in the local history (the app's own file; never sent anywhere).
    A no-op unless the user opted in to history."""
    if not _within_configured_folders(played.path):
        raise HTTPException(status_code=403, detail="path is outside the configured folders")
    if not load_config().history_enabled:
        return Response(status_code=204)
    p = Path(played.path)
    t = _parse_filename(p.stem)
    record_play(
        {
            "artist": t.artist,
            "title": t.title,
            "version": t.version or "",
            "format": p.suffix.lower().lstrip("."),
        }
    )
    return Response(status_code=204)


@api.get("/api/library/art")
def library_art(path: str) -> Response:
    """Embedded album art for a library/staging file (404 if the file has none).
    Lazy-loaded per row by the Library list; cached hard since art rarely changes."""
    if not _within_configured_folders(path):
        raise HTTPException(status_code=403, detail="path is outside the configured folders")
    cover = tags.read_cover(path)
    if cover is None:
        raise HTTPException(status_code=404, detail="no embedded album art")
    data, mime = cover
    return Response(content=data, media_type=mime, headers={"Cache-Control": "max-age=86400"})


@api.get("/api/waveform")
def waveform(path: str) -> dict:
    """Frequency-coloured waveform data (peaks + per-bucket RGB) for a track."""
    if not _within_configured_folders(path):
        raise HTTPException(status_code=403, detail="path is outside the configured folders")
    from api import waveform as wf  # lazy: keep numpy/soundfile out of startup path

    try:
        return wf.compute(path)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"could not analyze: {exc}") from exc


_AUDIO_MIME = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".aiff": "audio/aiff",
    ".aif": "audio/aiff",
    ".m4a": "audio/mp4",
}


def _playable_file(p: Path) -> tuple[Path, str]:
    """A browser-playable (file, mime) for p. Chromium can't decode AIFF, so
    transcode it to a 16-bit WAV once (cached in ~/.dj-agent-test-app/audio-cache, keyed by
    path+mtime) and serve that; every other format streams as-is."""
    if p.suffix.lower() not in (".aiff", ".aif"):
        return p, _AUDIO_MIME.get(p.suffix.lower(), "application/octet-stream")
    import hashlib

    import soundfile as sf  # lazy: keep it out of the startup path

    cache = Path.home() / ".dj-agent-test-app" / "audio-cache"
    cache.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(f"{p}:{p.stat().st_mtime_ns}".encode()).hexdigest()
    dest = cache / f"{key}.wav"
    if not dest.exists():
        data, sr = sf.read(str(p))
        sf.write(str(dest), data, sr, format="WAV", subtype="PCM_16")
    return dest, "audio/wav"


@api.get("/api/audio")
def audio(path: str) -> FileResponse:
    """Stream an audio file for in-app playback. Path-guarded to the library /
    staging folders; FileResponse handles HTTP range requests so seeking works."""
    if not _within_configured_folders(path):
        raise HTTPException(status_code=403, detail="path is outside the configured folders")
    p = Path(path)
    if not p.is_file():
        raise HTTPException(status_code=404, detail="file not found")
    try:
        served, mime = _playable_file(p)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"could not decode: {exc}") from exc
    return FileResponse(str(served), media_type=mime)


# ---- Catalogue (Deezer) ----------------------------------------------------------
# Track lookups; "owned" flags come from a filename-only library scan.


@api.exception_handler(CatalogueError)
async def catalogue_error(_: Request, exc: CatalogueError) -> JSONResponse:
    if isinstance(exc, RateLimited):
        return JSONResponse(
            {"detail": str(exc), "code": "quota_exceeded" if exc.quota else "rate_limited"},
            status_code=429,
            headers={"Retry-After": str(exc.retry_after)},
        )
    status = exc.status if exc.status in (400, 401, 403, 404) else 502
    return JSONResponse({"detail": str(exc), "code": "catalogue_error"}, status_code=status)


def _with_owned(tracks: list[dict]) -> list[dict]:
    idx = shared.library_index()
    return [{**t, "owned": bool(idx and idx.owns(t))} for t in tracks]


# ---- Spotify, from before: the app no longer uses it ------------------------------
# Someone who connected Spotify in an older version still has its sign-in saved
# (spotify.json): the window offers to delete it (and links to Spotify's own
# page for taking away the app's access, which only Spotify can do).

SPOTIFY_TOKENS = Path(DEFAULT_CONFIG_PATH).parent / "spotify.json"


@api.get("/api/spotify/leftover")
def spotify_leftover() -> dict:
    return {"connected": SPOTIFY_TOKENS.exists()}


@api.post("/api/spotify/forget")
def spotify_forget() -> dict:
    """Delete the app's saved Spotify sign-in (the app's own file only)."""
    SPOTIFY_TOKENS.unlink(missing_ok=True)
    return {"connected": False}


@api.get("/api/catalogue/artists/{artist_id}")
def catalogue_artist(artist_id: str, groups: str = "album,single,appears_on") -> dict:
    return shared.catalogue.artist_page(artist_id, groups=groups)


@api.get("/api/catalogue/artists/{artist_id}/tracks")
def catalogue_artist_tracks(artist_id: str, name: str) -> dict:
    """The artist's popular songs (search-ranked)."""
    return {"tracks": _with_owned(shared.catalogue.artist_tracks(artist_id, name, 20))}


@api.get("/api/catalogue/artists/{artist_id}/releases")
def catalogue_artist_releases(artist_id: str, groups: str) -> dict:
    return {"releases": shared.catalogue.artist_releases(artist_id, groups)}


@api.get("/api/catalogue/albums/{album_id}")
def catalogue_album(album_id: str) -> dict:
    page = shared.catalogue.album_page(album_id)
    return {**page, "tracks": _with_owned(page["tracks"])}


@api.get("/api/catalogue/search/preview")
def catalogue_search_preview(q: str) -> dict:
    preview = shared.catalogue.search_preview(q)
    return {"artists": preview["artists"][:3], "tracks": _with_owned(preview["tracks"][:5])}


@api.get("/api/catalogue/search")
def catalogue_search(q: str, offset: int = 0) -> dict:
    """Track search (Deezer)."""
    client = shared.catalogue
    tracks = client.search_tracks(q, offset) if offset else client.search_tracks(q)
    return {"tracks": _with_owned(tracks)}


@api.get("/api/catalogue/remixes")
def catalogue_remixes(artist: str, title: str, version: str = "") -> dict:
    """Other versions of a track (remixes, edits, dubs) on Deezer, without the
    original cut and the version given (the one the user has)."""
    tracks = find_remixes(artist, title, version, shared.catalogue.search_tracks)
    return {"tracks": _with_owned(tracks)}


@api.get("/api/library/shorter-cuts")
def library_shorter_cuts(artist: str, title: str, version: str = "") -> dict:
    """The library files an extended cut being added would replace: the same
    track and remix in a shorter cut. The window offers to move them to the
    Trash once the new one is in."""
    rows = shared.library_rows() or []
    return {
        "files": [
            {"path": r["path"], "name": Path(r["path"]).name, "version": r["version"]}
            for r in shorter_cuts(artist, title, version, rows)
        ]
    }


# ---- Library metadata -----------------------------------------------------------
# Spotify matches for library files, found by a background scan and confirmed by
# the user. Stored in the app's own metadata.json; files are never touched.

metadata_store = MetadataStore()
metadata_scanner = MetadataScanner()
musicbrainz = MusicBrainz()  # genres, by ISRC (Spotify no longer shares genres)


def _library_rows() -> list[dict]:
    cfg = load_config()
    if not cfg.library_path or not Path(cfg.library_path).is_dir():
        raise HTTPException(status_code=400, detail="choose a library folder first")
    root = Path(cfg.library_path)
    return [
        {
            "path": Path(t.path).relative_to(root).as_posix(),
            "artist": t.track.artist,
            "title": t.track.title,
            "version": t.track.version or "",
        }
        for t in FilesystemLibrary(cfg.library_path).owned()
    ]


@api.get("/api/metadata")
def metadata() -> dict:
    """Matches for the files in the current library folder. Others (e.g. from a
    folder used before) stay saved, but aren't shown."""
    try:
        here = {r["path"] for r in _library_rows()}
    except HTTPException:
        here = set()
    entries = {k: v for k, v in metadata_store.all().items() if k in here}
    return {"entries": entries, "scan": metadata_scanner.state}


class ScanIn(BaseModel):
    mode: str = "missing"  # "missing": not looked at yet; "all": everything not confirmed


@api.post("/api/metadata/scan", status_code=202)
def metadata_scan(req: ScanIn) -> dict:
    if req.mode not in ("missing", "all"):
        raise HTTPException(status_code=400, detail="mode must be missing or all")
    rows = _library_rows()
    # On Deezer (each user's own allowance): no Spotify connection needed.
    started = metadata_scanner.start(
        rows,
        shared.catalogue.search_tracks,
        metadata_store,
        mode=req.mode,
        album_label=shared.catalogue.album_label,
        genres=musicbrainz.genres_for_isrc,
    )
    if not started:
        raise HTTPException(status_code=409, detail="a scan is already running")
    return metadata_scanner.state


@api.post("/api/metadata/scan/stop")
def metadata_scan_stop() -> dict:
    metadata_scanner.stop()
    return metadata_scanner.state


class ConfirmIn(BaseModel):
    path: str
    uri: str | None = None  # one of the stored candidates
    track: dict | None = None  # or a track the user found by searching


@api.post("/api/metadata/confirm")
def metadata_confirm(req: ConfirmIn) -> dict:
    if metadata_store.get(req.path) is None:
        raise HTTPException(status_code=404, detail="that file hasn't been looked up")
    try:
        return metadata_store.confirm(req.path, req.uri, track=req.track)
    except KeyError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err


@api.post("/api/metadata/confirm-exact")
def metadata_confirm_exact() -> dict:
    return {"confirmed": metadata_store.confirm_exact()}


class EditIn(BaseModel):
    path: str
    fields: dict[str, str | None]


@api.post("/api/metadata/edit")
def metadata_edit(req: EditIn) -> dict:
    """The user's own album / release date / label / genre for a track."""
    if metadata_store.get(req.path) is None:
        raise HTTPException(status_code=404, detail="that file hasn't been looked up")
    return metadata_store.edit(req.path, req.fields)


class PathIn(BaseModel):
    path: str


@api.post("/api/metadata/reject")
def metadata_reject(req: PathIn) -> dict:
    if metadata_store.get(req.path) is None:
        raise HTTPException(status_code=404, detail="that file hasn't been looked up")
    return metadata_store.reject(req.path)


# ---- Wishlist: api/wishlist_routes.py ------------------------------------------

api.include_router(wishlist_routes.router)


# ---- Saved sets and For you: api/sets_routes.py -------------------------------

api.include_router(sets_routes.router)


# ---- Account (worker/ sign-in) and problem reports with logs ------------------
# Testers sign in once with the account the developer made; the proxy's token
# is kept (dj_agent/account.py) and sent with every proxy request.

account = account_mod.current()
LOGS_DIR = account_mod.APP_DIR


@api.get("/api/account")
def account_status() -> dict:
    return account.status()


class SignInIn(BaseModel):
    username: str
    password: str


@api.post("/api/account/sign-in")
def account_sign_in(req: SignInIn) -> dict:
    """Sign in to the app's service (once: kept for later launches)."""
    try:
        account.sign_in(req.username, req.password)
    except account_mod.BadLogin as exc:
        raise HTTPException(status_code=401, detail="Wrong username or password") from exc
    except account_mod.Unavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return account.status()


@api.delete("/api/account")
def account_sign_out() -> dict:
    """Forget the sign-in (the app's account.json only)."""
    account.sign_out()
    return account.status()


class ReportIn(BaseModel):
    problem: str = "general"
    note: str = ""
    # Attach the ends of the app's and Soulseek's logs.
    logs: bool = False


@api.post("/api/report")
def send_report(req: ReportIn) -> dict:
    """Send a problem report to the developer, filed under the tester's name."""
    cfg = load_config()
    logs = ""
    if req.logs:
        flags = ", ".join(k for k, on in (cfg.features or {}).items() if on) or "none"
        logs = account_mod.collect_logs(LOGS_DIR, extra={"Features on": flags})
    try:
        return {"id": account.send_report(req.problem, req.note, logs)}
    except account_mod.NotSignedIn as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    except account_mod.Unavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@api.on_event("startup")
def _log_to_file() -> None:
    """Keep the sidecar's log in the app's folder (logs/sidecar.log, rotated),
    so a report can include it: request lines left out (they're constant).
    After uvicorn has set up its logging (which would drop this handler), and
    only in the real app (main), not tests."""
    if not os.environ.get("DJ_AGENT_FILE_LOG"):
        return
    import logging
    from logging.handlers import RotatingFileHandler

    folder = LOGS_DIR / "logs"
    folder.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        folder / "sidecar.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    for name in ("", "uvicorn.error"):
        logging.getLogger(name).addHandler(handler)
    logging.getLogger().setLevel(logging.INFO)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--port", type=int, default=int(os.environ.get("DJ_AGENT_API_PORT", "8766"))
    )
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    import uvicorn

    from dj_agent.tls import use_system_certificates

    use_system_certificates()
    os.environ["DJ_AGENT_FILE_LOG"] = "1"
    uvicorn.run(api, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
