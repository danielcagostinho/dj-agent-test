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
import html
import os
import re
import threading
import time
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import BaseModel

from api import soulseek_routes as sk
from dj_agent import app as dj
from dj_agent import importer, quality, tags
from dj_agent import staging as staging_mod
from dj_agent.analysis import AnalysisCache, AnalysisScanner
from dj_agent.config import (
    DEFAULT_CONFIG_PATH,
    complete_onboarding_steps,
    configure,
    configure_staging,
    load_config,
    set_download_prefs,
    set_feature,
    set_history,
    set_playlist_hidden,
)
from dj_agent.covers import CoverCache
from dj_agent.covers import prefetch as prefetch_covers
from dj_agent.deezer import DeezerClient
from dj_agent.feedback import FeedbackThrottle
from dj_agent.library import (
    FilesystemLibrary,
    _parse_filename,
    count_audio_files,
    folder_fingerprint,
)
from dj_agent.match import LibraryIndex, _version, normalize, shorter_cut
from dj_agent.metadata import MetadataScanner, MetadataStore, lookup
from dj_agent.musicbrainz import MusicBrainz
from dj_agent.quality import QualityCache, QualityScanner
from dj_agent.sets import (
    SearchBusy,
    SetsStore,
    fetch_details,
    fetch_youtube_sources,
    parse_set_url,
    search_youtube,
    tracklist_from_description,
)
from dj_agent.spotify import (
    PROXY_URL,
    FileStore,
    NotConnected,
    RateLimited,
    SpotifyAuth,
    SpotifyClient,
    SpotifyError,
)
from dj_agent.spotify_cache import SpotifyCache
from dj_agent.suggestions import ForYouStore, rank_artists, split_artists
from dj_agent.tracklist import find_url, parse_tracklist, tracklist_title
from dj_agent.updates import UpdateChecker, is_newer
from dj_agent.wishlist import WishlistStore, find_in_catalogue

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
SPOTIFY_CALLBACK = "/callback"


# Middleware registered before CORS sits inside it, so CORS stays the outer layer:
# it answers preflights itself and every refusal below keeps its CORS headers.
# Starlette runs the last-registered first: host check → token.
@api.middleware("http")
async def require_launch_token(request: Request, call_next):
    expected = os.environ.get(TOKEN_ENV)
    # Spotify's sign-in sends the browser back here, which can't carry the token;
    # the sign-in's single-use `state` (checked in the route) protects it instead.
    if expected and request.url.path != SPOTIFY_CALLBACK:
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


class OnboardingIn(BaseModel):
    completed: list[str]


@api.post("/api/settings/onboarding")
def settings_onboarding(progress: OnboardingIn) -> dict:
    """Mark onboarding steps as done, so a later version shows only new ones."""
    complete_onboarding_steps(progress.completed)
    return dj.settings_status()


class HiddenPlaylistIn(BaseModel):
    id: str
    hidden: bool


@api.put("/api/settings/hidden-playlists")
def settings_hidden_playlists(choice: HiddenPlaylistIn) -> dict:
    """Hide a Spotify playlist from the app's lists, or show it again. Saved in
    the app's own config; nothing changes on Spotify."""
    cfg = set_playlist_hidden(choice.id, choice.hidden)
    return {"hidden_playlists": cfg.hidden_playlists}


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
    return {"configured": True, "total": len(rows), "rows": rows}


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
    return {
        "library": folder_fingerprint(cfg.library_path) if cfg.library_path else None,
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
    idx = _library_index()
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
    urls = [i.get("image") for i in wishlist.all()]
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
sk.wishes = lambda: wishlist.all()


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
    entry = lookup({"artist": artist, "title": title, "version": version}, catalogue.search_tracks)
    match = entry["spotify"]
    release = {}
    if match and match.get("album_id"):
        with contextlib.suppress(Exception):
            release = catalogue.album(match["album_id"])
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


@api.post("/api/staging/approve")
def staging_approve(req: StagingApproveIn) -> dict:
    cfg = load_config()
    if not cfg.library_path or not cfg.staging_path:
        raise HTTPException(status_code=400, detail="choose your Library and Staging folders first")
    cover = None
    image = (req.match or {}).get("image")
    if image:
        with contextlib.suppress(Exception):  # no cover (e.g. Deezer refusing) is fine
            cover = covers.get(image)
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
    if req.match:
        metadata_store.put(
            dest.relative_to(Path(cfg.library_path)).as_posix(),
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


# ---- Spotify -----------------------------------------------------------------
# Talks to Spotify on the user's behalf: reads and edits their playlists. Never
# touches the user's files; "owned" flags come from a filename-only library scan.

spotify_auth = SpotifyAuth(FileStore())
_spotify: SpotifyClient | None = None
# Catalogue answers on disk (Deezer, Spotify, YouTube search): repeats cost no quota.
catalogue_cache = SpotifyCache()
# Why the last sign-in didn't work (shown in the app), until a new one starts.
_signin_problem: dict | None = None


def spotify_client() -> SpotifyClient:
    global _spotify
    if _spotify is None:
        _spotify = SpotifyClient(spotify_auth, cache=catalogue_cache)
    return _spotify


_proxy: SpotifyClient | None = None


def proxy_client() -> SpotifyClient | None:
    """The search proxy (app-only token), if this build has one."""
    global _proxy
    if _proxy is None and PROXY_URL:
        _proxy = SpotifyClient(None, api_base=PROXY_URL, cache=catalogue_cache)
    return _proxy


# Track lookups (search, artists, releases, matching, the metadata scan): Deezer,
# asked from each user's own computer, so nothing shares the developer's Spotify
# quota. Spotify is only for the user's playlists (and Spotify-playlist matches).
catalogue = DeezerClient(cache=catalogue_cache)


def public_client() -> SpotifyClient:
    """For catalogue calls (search, artists, releases): the user's own sign-in if
    they've connected Spotify, else the search proxy."""
    if spotify_auth.connected():
        return spotify_client()
    proxy = proxy_client()
    if proxy is None:
        raise NotConnected("connect Spotify to search")
    return proxy


def _reset_spotify_client() -> None:
    global _spotify
    _spotify = None  # forget the cached user after connecting / disconnecting


@api.exception_handler(SpotifyError)
async def spotify_error(_: Request, exc: SpotifyError) -> JSONResponse:
    if isinstance(exc, NotConnected):
        return JSONResponse({"detail": str(exc), "code": "not_connected"}, status_code=401)
    if isinstance(exc, RateLimited):
        return JSONResponse(
            {"detail": str(exc), "code": "quota_exceeded" if exc.quota else "rate_limited"},
            status_code=429,
            headers={"Retry-After": str(exc.retry_after)},
        )
    status = exc.status if exc.status in (400, 403, 404) else 502
    return JSONResponse({"detail": str(exc), "code": "spotify_error"}, status_code=status)


def _library_index() -> LibraryIndex | None:
    cfg = load_config()
    if not cfg.library_path or not Path(cfg.library_path).is_dir():
        return None
    rows = [
        {"artist": t.track.artist, "title": t.track.title, "version": t.track.version or ""}
        for t in FilesystemLibrary(cfg.library_path).owned()
    ]
    return LibraryIndex(rows)


def _with_owned(tracks: list[dict]) -> list[dict]:
    idx = _library_index()
    return [{**t, "owned": bool(idx and idx.owns(t))} for t in tracks]


def _not_connected(problem: dict | None = None) -> dict:
    return {
        "connected": False,
        "user": None,
        "public_search": proxy_client() is not None,
        **(problem or {}),
    }


@api.get("/api/spotify/status")
def spotify_status() -> dict:
    if not spotify_auth.connected():
        return _not_connected(_signin_problem)
    try:
        return {"connected": True, "user": spotify_client().me(), "public_search": True}
    except NotConnected:
        return _not_connected()
    except SpotifyError as err:
        if err.status == 403:
            # Signed in, but Spotify refuses this account: on the Personal tier
            # that means it isn't on the app's allowlist. Sign out so a retry
            # after being added starts clean.
            spotify_auth.disconnect()
            _reset_spotify_client()
            return _not_connected({"problem": "not_allowed"})
        raise


@api.post("/api/spotify/connect")
def spotify_connect(request: Request) -> dict:
    """Start signing in. The app opens `auth_url` in the browser; Spotify sends the
    user back to this sidecar's /callback on the same loopback port."""
    global _signin_problem
    _signin_problem = None
    redirect_uri = f"http://127.0.0.1:{request.url.port}{SPOTIFY_CALLBACK}"
    return {"auth_url": spotify_auth.begin(redirect_uri)}


def _callback_page(title: str, message: str, status: int) -> HTMLResponse:
    body = (
        "<!doctype html><meta charset='utf-8'><title>dj-agent-test</title>"
        "<body style='font-family:system-ui;background:#0f0f11;color:#eee;"
        "display:grid;place-items:center;height:100vh;margin:0'>"
        f"<div style='text-align:center'><h1>{html.escape(title)}</h1>"
        f"<p>{html.escape(message)}</p></div>"
    )
    return HTMLResponse(body, status_code=status)


@api.get(SPOTIFY_CALLBACK)
def spotify_callback(code: str | None = None, state: str | None = None, error: str | None = None):
    global _signin_problem
    if error or not code or not state:
        reason = (error or "no_code")[:64]
        _signin_problem = {"problem": "sign_in_failed", "detail": reason}
        return _callback_page(
            "Spotify was not connected",
            "Close this tab and go back to the app: it explains what happened.",
            400,
        )
    try:
        spotify_auth.complete(code, state)
    except SpotifyError:
        _signin_problem = {"problem": "sign_in_failed", "detail": "exchange_failed"}
        return _callback_page(
            "Spotify was not connected",
            "Close this tab and go back to the app: it explains what happened.",
            400,
        )
    _reset_spotify_client()
    return _callback_page(
        "Spotify connected", "You can close this tab and go back to the app.", 200
    )


@api.post("/api/spotify/disconnect")
def spotify_disconnect() -> dict:
    spotify_auth.disconnect()
    _reset_spotify_client()
    return {"connected": False, "user": None}


@api.get("/api/spotify/playlists")
def spotify_playlists() -> dict:
    hidden = set(load_config().hidden_playlists)
    lists = spotify_client().playlists()
    return {"playlists": [{**p, "hidden": p["id"] in hidden} for p in lists]}


class NewPlaylistIn(BaseModel):
    name: str
    public: bool = False
    description: str | None = None
    uris: list[str] = []  # tracks to start it with, in order (e.g. a set's)


@api.post("/api/spotify/playlists")
def spotify_create_playlist(new: NewPlaylistIn) -> dict:
    name = new.name.strip()[:100]
    if not name:
        raise HTTPException(status_code=400, detail="a playlist needs a name")
    if any(not u.startswith("spotify:track:") for u in new.uris):
        raise HTTPException(status_code=400, detail="only Spotify tracks can be added")
    client = spotify_client()
    created = client.create_playlist(name, public=new.public, description=new.description)
    if new.uris:
        client.add_items(created["id"], new.uris)
        created = {**created, "total": len(new.uris)}
    return created


@api.delete("/api/spotify/playlists/{playlist_id}", status_code=204)
def spotify_remove_playlist(playlist_id: str) -> Response:
    spotify_client().remove_playlist(playlist_id)
    return Response(status_code=204)


@api.get("/api/spotify/playlists/{playlist_id}/items")
def spotify_playlist_items(playlist_id: str) -> dict:
    return {"tracks": _with_owned(spotify_client().playlist_items(playlist_id))}


class UrisIn(BaseModel):
    uris: list[str]


@api.post("/api/spotify/playlists/{playlist_id}/items", status_code=204)
def spotify_add_items(playlist_id: str, items: UrisIn) -> Response:
    spotify_client().add_items(playlist_id, items.uris)
    return Response(status_code=204)


@api.delete("/api/spotify/playlists/{playlist_id}/items", status_code=204)
def spotify_remove_items(playlist_id: str, items: UrisIn) -> Response:
    spotify_client().remove_items(playlist_id, items.uris)
    return Response(status_code=204)


@api.get("/api/catalogue/artists/{artist_id}")
def catalogue_artist(artist_id: str, groups: str = "album,single,appears_on") -> dict:
    return catalogue.artist_page(artist_id, groups=groups)


@api.get("/api/catalogue/artists/{artist_id}/tracks")
def catalogue_artist_tracks(artist_id: str, name: str) -> dict:
    """The artist's popular songs (search-ranked; Spotify blocks real top tracks)."""
    return {"tracks": _with_owned(catalogue.artist_tracks(artist_id, name, 20))}


@api.get("/api/catalogue/artists/{artist_id}/releases")
def catalogue_artist_releases(artist_id: str, groups: str) -> dict:
    return {"releases": catalogue.artist_releases(artist_id, groups)}


@api.get("/api/catalogue/albums/{album_id}")
def catalogue_album(album_id: str) -> dict:
    page = catalogue.album_page(album_id)
    return {**page, "tracks": _with_owned(page["tracks"])}


@api.get("/api/catalogue/search/preview")
def catalogue_search_preview(q: str) -> dict:
    preview = catalogue.search_preview(q)
    return {"artists": preview["artists"][:3], "tracks": _with_owned(preview["tracks"][:5])}


@api.get("/api/catalogue/search")
def catalogue_search(q: str, offset: int = 0, service: str = "deezer") -> dict:
    """Track search: Deezer, or Spotify for tracks going into a Spotify playlist."""
    client = public_client() if service == "spotify" else catalogue
    tracks = client.search_tracks(q, offset) if offset else client.search_tracks(q)
    return {"tracks": _with_owned(tracks)}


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
        catalogue.search_tracks,
        metadata_store,
        mode=req.mode,
        album_label=catalogue.album_label,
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


# ---- Wishlist ---------------------------------------------------------------------
# Tracks the user wants and doesn't have yet; the app's own wishlist.json.

wishlist = WishlistStore()


class UriIn(BaseModel):
    uri: str


def _wishlist_files() -> list[dict]:
    """Every audio file in the staging and library folders, identified by its
    filename, for matching wishes against."""
    cfg = load_config()
    files = []
    for folder, base in (("library", cfg.library_path), ("staging", cfg.staging_path)):
        if not base or not Path(base).is_dir():
            continue
        for t in FilesystemLibrary(base).owned():
            files.append(
                {
                    "folder": folder,
                    "artist": t.track.artist,
                    "title": t.track.title,
                    "version": t.track.version or "",
                    "path": t.path,
                    "name": Path(t.path).name,
                }
            )
    return files


@api.get("/api/wishlist")
def wishlist_items() -> dict:
    """The wishlist, after checking the folders for wished-for tracks that have
    arrived (each wish's `arrival`, until the user reviews it)."""
    wishlist.check(_wishlist_files())
    # A wish downloaded from its own Soulseek button: the user picked that file
    # for it, so when it turns up it's got, with no "check it's right" review.
    for i in wishlist.all():
        if i.get("arrival") and not i.get("got_at"):
            found = sk.soulseek_found.get(i["uri"]) or {}
            if found.get("download"):
                wishlist.confirm(i["uri"])
    items = wishlist.all()
    _link_to_sets(items)
    _sets_playing(items)
    if load_config().features.get("soulseek"):
        # Watched on Soulseek, when it was first found there, and a download
        # the user started for it (with its progress in slskd).
        states = None
        for i in items:
            found = sk.soulseek_found.get(i["uri"])
            if not found:
                continue
            found = dict(found)
            if dl := found.get("download"):
                if states is None:
                    states = sk.download_states()
                live = states.get((dl["username"], dl["filename"]))
                found["download"] = {**dl, **(live or {"state": "unknown"})}
            i["soulseek"] = found
    return {"items": items}


def _link_to_sets(items: list[dict]) -> None:
    """For wishes added from a tracklist: the saved set it belongs to (same
    tracklist link or name) and when the track plays in it (`from_set`), so the
    wishlist can play that moment for context."""
    saved = sets.all()
    if not saved:
        return
    indexes: dict[str, LibraryIndex] = {}
    for i in items:
        src = i.get("source") or {}
        if not (src.get("tracklist") or src.get("tracklist_url")):
            continue
        url, name = src.get("tracklist_url"), normalize(src.get("tracklist"))
        s = next(
            (
                x
                for x in saved
                if (url and url in (x.get("tracklist_url"), x.get("url")))
                or (name and normalize(x.get("title")) == name)
            ),
            None,
        )
        if not s:
            continue
        lines = s.get("tracklist") or []
        at = None
        if i.get("kind") == "id":
            hit = next((t for t in lines if t["id"] and t["n"] == i.get("position")), None)
        else:
            want = {
                "artists": i.get("artists") or split_artists(i.get("artist") or ""),
                "title": i.get("title"),
                "version": i.get("version") or "",
            }
            if s["id"] not in indexes:
                indexes[s["id"]] = LibraryIndex([t for t in lines if not t["id"]])
            found = indexes[s["id"]].find(want)
            hit = found[0] if found else None
        if hit:
            at = hit.get("at")
        i["from_set"] = {"id": s["id"], "title": s["title"], "at": at}


def _sets_playing(items: list[dict]) -> None:
    """Each wish's `in_sets`: the saved sets whose tracklist plays it (by name,
    however it was wished for) or that it was added from, A-Z, so the
    wishlist can be filtered by set."""
    rows = [
        {**t, "set": {"id": s["id"], "title": s["title"]}}
        for s in sets.all()
        for t in s.get("tracklist") or []
        if not t["id"]
    ]
    index = LibraryIndex(rows) if rows else None
    for i in items:
        found: dict[str, dict] = {}
        if index and i.get("kind") != "id":
            want = {
                "artists": i.get("artists") or split_artists(i.get("artist") or ""),
                "title": i.get("title"),
                "version": i.get("version") or "",
            }
            for r in index.find(want):
                found.setdefault(r["set"]["id"], r["set"])
        if fs := i.get("from_set"):
            found.setdefault(fs["id"], {"id": fs["id"], "title": fs["title"]})
        i["in_sets"] = sorted(found.values(), key=lambda x: x["title"].lower())


def _set_wishes(set_id: str) -> list[dict]:
    """Wishes still being looked for that came from this set's tracklist."""
    items = wishlist.all()
    _link_to_sets(items)
    return [
        i for i in items if (i.get("from_set") or {}).get("id") == set_id and not i.get("got_at")
    ]


@api.get("/api/sets/{set_id}/wishes")
def set_wishes_count(set_id: str) -> dict:
    return {"count": len(_set_wishes(set_id))}


@api.delete("/api/sets/{set_id}/wishes")
def set_wishes_clear(set_id: str) -> dict:
    """Take every wish from this set off the wishlist (ones already got stay)."""
    removed = sum(1 for i in _set_wishes(set_id) if wishlist.remove(i["uri"]))
    return {"removed": removed}


@api.post("/api/wishlist/confirm")
def wishlist_confirm(req: UriIn) -> dict:
    item = wishlist.confirm(req.uri)
    if not item:
        raise HTTPException(status_code=404, detail="nothing to confirm")
    return {"item": item}


@api.post("/api/wishlist/reject")
def wishlist_reject(req: UriIn) -> dict:
    item = wishlist.reject(req.uri)
    if not item:
        raise HTTPException(status_code=404, detail="nothing to reject")
    wishlist.check(_wishlist_files())  # another file may be the right one
    return {"item": item}


class WishIn(BaseModel):
    track: dict
    source: dict | None = None  # e.g. the playlist it was added from


@api.post("/api/wishlist")
def wishlist_add(req: WishIn) -> JSONResponse:
    if not _is_catalogue_track(req.track):
        raise HTTPException(status_code=400, detail="a wish needs a Deezer or Spotify track")
    item, added = wishlist.add(req.track, source=req.source)
    return JSONResponse({"item": item, "added": added}, status_code=201 if added else 200)


def _is_catalogue_track(t: dict) -> bool:
    """A track from the catalogue (Deezer, or Spotify for older wishes)."""
    uri = t.get("uri")
    return (
        isinstance(uri, str)
        and uri.startswith(("deezer:track:", "spotify:track:"))
        and bool(t.get("title"))
    )


class BulkWishIn(BaseModel):
    tracks: list[dict] = []
    ids: list[dict] = []  # unidentified tracks: kept only with the tracklist's link
    unmatched: list[dict] = []  # tracks Spotify doesn't have, kept as written
    # Remixes Spotify only has the original of: {track: the original, version}.
    remixes: list[dict] = []
    source: dict | None = None


@api.post("/api/wishlist/bulk")
def wishlist_add_many(req: BulkWishIn) -> dict:
    """Add several tracks at once (the picks from a pasted tracklist), and any
    unidentified ones to keep an eye on."""
    source = req.source or {}
    if not (req.tracks or req.ids or req.unmatched or req.remixes) or not all(
        _is_catalogue_track(t) for t in req.tracks
    ):
        raise HTTPException(status_code=400, detail="every wish needs a Deezer or Spotify track")
    if not all(
        (u.get("artist") or "").strip() and (u.get("title") or "").strip() for u in req.unmatched
    ):
        raise HTTPException(status_code=400, detail="each track needs an artist and a title")
    if not all(
        _is_catalogue_track(r.get("track") or {}) and (r.get("version") or "").strip()
        for r in req.remixes
    ):
        raise HTTPException(status_code=400, detail="a remix needs its original and its version")
    url = source.get("tracklist_url")
    if req.ids and not (isinstance(url, str) and re.match(r"^https?://\S+$", url)):
        raise HTTPException(status_code=400, detail="IDs need the tracklist's web link")
    added = wishlist.add_many(req.tracks, source=source) if req.tracks else 0
    if req.ids:
        added += wishlist.add_ids(req.ids, source=source)
    if req.unmatched:
        added += wishlist.add_unmatched(req.unmatched, source=source)
    if req.remixes:
        added += wishlist.add_remixes(req.remixes, source=source)
    return {"added": added}


class TracklistIn(BaseModel):
    text: str


@api.post("/api/wishlist/tracklist/parse")
def wishlist_tracklist_parse(req: TracklistIn) -> dict:
    """The tracks in a pasted tracklist, the first web link in it (often the
    tracklist's own page) and the set's name if the paste starts with one.
    Reads the text only; no Spotify calls."""
    text = req.text[:100_000]
    return {
        "tracks": parse_tracklist(text),
        "url": find_url(text),
        "title": tracklist_title(text),
    }


class TracklistLineIn(BaseModel):
    artist: str
    title: str
    version: str = ""
    # "spotify" when the matches go into a Spotify playlist (they need Spotify
    # ids); otherwise the catalogue (Deezer).
    service: str = "deezer"


class _LongWait(Exception):
    def __init__(self, err: RateLimited):
        self.err = err


@api.post("/api/wishlist/tracklist/match")
def wishlist_tracklist_match(req: TracklistLineIn) -> dict:
    """One tracklist line looked up on Spotify (the exact cut, else the
    original), and whether it's already owned or wished for. The window calls
    this line by line, so a long Spotify wait goes back to it as a 429 rather
    than holding the request."""
    client = public_client() if req.service == "spotify" else catalogue

    def search(q: str) -> list[dict]:
        try:
            return client.search_tracks(q)
        except RateLimited as err:
            if err.retry_after > 5:
                raise _LongWait(err) from err
            raise

    row = {"artist": req.artist, "title": req.title, "version": req.version}
    swapped = False
    try:
        entry = lookup(row, search)
        if not entry["spotify"]:
            # Many lists write "Title - Artist": try it the other way round.
            flipped = lookup({**row, "artist": req.title, "title": req.artist}, search)
            if flipped["spotify"]:
                entry, swapped = flipped, True
    except _LongWait as wait:
        raise wait.err from None
    match = entry["spotify"]
    # Only the original found: what's wanted (owned or wished?) is the remix.
    wanted = (
        {**match, "uri": None, "version": req.version}
        if match and entry["match"] == "original"
        else match
    )
    owned = bool(wanted) and bool((idx := _library_index()) and idx.owns(wanted))
    return {
        "match": match,
        "kind": entry["match"],
        "owned": owned,
        "wished": bool(wanted) and wishlist.wished(wanted),
        "swapped": swapped,
    }


# Written wishes (tracklist lines not found then) looked up again on Deezer:
# the same cut becomes that track, else the original's cover is used.
_lookup_state: dict = {"running": False, "result": None, "error": None}
_lookup_lock = threading.Lock()


def _run_wishlist_lookup() -> None:
    try:
        result = find_in_catalogue(
            wishlist, catalogue.search_tracks, renamed=sk.soulseek_found.rename
        )
        _lookup_state.update(running=False, result=result)
    except Exception as exc:
        _lookup_state.update(running=False, error=str(exc) or "the lookup failed")


@api.post("/api/wishlist/lookup", status_code=202)
def wishlist_lookup() -> dict:
    """Start looking written wishes up on Deezer (one run at a time)."""
    with _lookup_lock:
        if not _lookup_state["running"]:
            _lookup_state.update(running=True, result=None, error=None)
            threading.Thread(target=_run_wishlist_lookup, daemon=True).start()
    return dict(_lookup_state)


@api.get("/api/wishlist/lookup")
def wishlist_lookup_state() -> dict:
    return {**_lookup_state, "waiting": len(wishlist.written_without_cover())}


@api.post("/api/wishlist/remove")
def wishlist_remove(req: UriIn) -> dict:
    if not wishlist.remove(req.uri):
        raise HTTPException(status_code=404, detail="not on the wishlist")
    return {"removed": req.uri}


# ---- Saved sets ----------------------------------------------------------------
# YouTube / SoundCloud mixes the user keeps to listen back to; the app's own
# sets.json. Details come from the sites' public oEmbed.

sets = SetsStore()


@api.get("/api/sets")
def sets_all() -> dict:
    return {"sets": sets.all(), "crates": sets.crates()}


class CrateIn(BaseModel):
    name: str


@api.post("/api/sets/crates")
def sets_add_crate(req: CrateIn) -> dict:
    try:
        return {"crate": sets.add_crate(req.name)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@api.put("/api/sets/crates/{crate_id}")
def sets_rename_crate(crate_id: str, req: CrateIn) -> dict:
    try:
        crate = sets.rename_crate(crate_id, req.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not crate:
        raise HTTPException(status_code=404, detail="no such crate")
    return {"crate": crate}


@api.delete("/api/sets/crates/{crate_id}")
def sets_remove_crate(crate_id: str) -> Response:
    """Deletes the crate only; its sets stay saved."""
    if not sets.remove_crate(crate_id):
        raise HTTPException(status_code=404, detail="no such crate")
    return Response(status_code=204)


class SetCratesIn(BaseModel):
    crates: list[str]


@api.put("/api/sets/{set_id}/crates")
def sets_set_crates(set_id: str, req: SetCratesIn) -> dict:
    s = sets.set_crates(set_id, req.crates)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


# ---- For you: sets by the user's artists -----------------------------------------

for_you = ForYouStore()
FOR_YOU_ARTISTS = 8


@api.get("/api/sets/for-you")
def sets_for_you() -> dict:
    """The user's artists (library, wishlist, saved sets' tracklists; pinned
    first, hidden never) and sets of theirs on YouTube they haven't saved."""
    cfg = load_config()
    library = []
    if cfg.library_path and Path(cfg.library_path).is_dir():
        library = [t.track.artist for t in FilesystemLibrary(cfg.library_path).owned()]
    wished = [i.get("artist") or "" for i in wishlist.all() if i.get("kind") != "id"]
    saved = sets.all()
    in_sets = [t["artist"] for s in saved for t in (s.get("tracklist") or []) if not t["id"]]
    ranked = rank_artists(library=library, wishlist=wished, sets=in_sets)
    artists = for_you.pick(ranked, limit=FOR_YOU_ARTISTS)
    exclude = {s["key"] for s in saved if s["platform"] == "youtube"}
    out = for_you.suggestions([a["name"] for a in artists], search=search_youtube, exclude=exclude)
    for row in out["rows"]:
        for v in row["sets"]:
            v["url"] = f"https://www.youtube.com/watch?v={v['id']}"
    return {"artists": artists, **out, "preferences": for_you.preferences()}


class ArtistPrefIn(BaseModel):
    name: str
    action: str  # pin / unpin / hide / unhide


@api.post("/api/sets/for-you/artist")
def sets_for_you_artist(req: ArtistPrefIn) -> dict:
    if req.action not in {"pin", "unpin", "hide", "unhide"} or not req.name.strip():
        raise HTTPException(status_code=400, detail="pin, unpin, hide or unhide an artist")
    for_you.set_artist(req.name.strip()[:100], req.action)
    return for_you.preferences()


class DismissIn(BaseModel):
    id: str


@api.post("/api/sets/for-you/dismiss")
def sets_for_you_dismiss(req: DismissIn) -> Response:
    """Don't suggest this video again."""
    for_you.dismiss(req.id[:20])
    return Response(status_code=204)


YT_SEARCH_TTL = 86_400  # YouTube searches are expensive: keep answers a day


@api.get("/api/sets/search")
def sets_search(q: str) -> JSONResponse:
    """YouTube videos to save as sets. Cached on disk for a day (as well as at
    the proxy): each YouTube search costs a lot of the shared daily allowance."""
    query = " ".join(q.split()).lower()[:200]
    if not query:
        raise HTTPException(status_code=400, detail="search for something")
    key = f"/yt/search?q={query}"
    items = (catalogue_cache.get(key) or {}).get("items")
    if items is None:
        try:
            items = search_youtube(query)
        except SearchBusy as busy:
            return JSONResponse(
                {"detail": "YouTube search is busy; try again later", "code": "rate_limited"},
                status_code=429,
                headers={"Retry-After": str(busy.retry_after)},
            )
        except LookupError as exc:  # the proxy has no search (not set up there)
            raise HTTPException(
                status_code=503,
                detail="YouTube search isn't available right now; paste a link instead",
            ) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail="couldn't reach YouTube") from exc
        catalogue_cache.put(key, {"items": items}, YT_SEARCH_TTL)
    for it in items:
        it["url"] = f"https://www.youtube.com/watch?v={it['id']}"
    return JSONResponse({"items": items})


@api.get("/api/sets/preview")
def sets_preview(url: str) -> dict:
    """A set's details and player without saving it, to listen first. `saved`
    is the saved set's id if it's already saved."""
    link = parse_set_url(url)
    if not link:
        raise HTTPException(status_code=400, detail="paste a YouTube or SoundCloud link to a set")
    existing = next(
        (s for s in sets.all() if (s["platform"], s["key"]) == (link["platform"], link["key"])),
        None,
    )
    if existing:
        return {"set": existing, "saved": existing["id"]}
    try:
        details = fetch_details(link)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail="couldn't reach the site; try again") from exc
    # Its tracklists too (chapters, description, a top comment), so it can be
    # looked at before saving. Best effort.
    found: dict[str, str] = {}
    with contextlib.suppress(Exception):
        found = _page_sources(link, details)
    source = next(iter(found), None)
    text = found.get(source, "") if source else ""
    return {
        "set": {
            "id": f"preview:{link['platform']}:{link['key']}",
            **link,
            "title": details.get("title") or link["url"],
            "author": details.get("author"),
            "image": details.get("image"),
            "embed": details.get("embed"),
            "added_at": 0,
            "tracklist": parse_tracklist(text) or None if text else None,
            "tracklist_text": text or None,
            "tracklist_url": None,
            "tracklist_source": source,
            "tracklist_sources": found,
            "sources_checked": True,
            "tracklist_checked": True,
        },
        "saved": None,
    }


class SetIn(BaseModel):
    url: str


@api.post("/api/sets")
def sets_add(req: SetIn) -> JSONResponse:
    link = parse_set_url(req.url)
    if not link:
        raise HTTPException(status_code=400, detail="paste a YouTube or SoundCloud link to a set")
    existing = next(
        (s for s in sets.all() if (s["platform"], s["key"]) == (link["platform"], link["key"])),
        None,
    )
    if existing:
        return JSONResponse({"set": existing, "added": False})
    try:
        details = fetch_details(link)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:  # the site is down or unreachable
        raise HTTPException(status_code=502, detail="couldn't reach the site; try again") from exc
    s, added = sets.add(link, details)
    if added:
        # The video's chapters, or the SoundCloud description's tracklist, are
        # often the set's tracklist. Best effort: never fails a save.
        with contextlib.suppress(Exception):
            s = sets.set_sources(s["id"], _page_sources(link, details)) or s
        sets.mark_checked(s["id"])
        s = next((x for x in sets.all() if x["id"] == s["id"]), s)
    return JSONResponse({"set": s, "added": added}, status_code=201 if added else 200)


def _page_sources(link: dict, details: dict | None = None) -> dict[str, str]:
    """The tracklists a set's page offers: a YouTube video's chapters,
    description and top comment, or a SoundCloud upload's description."""
    if link["platform"] == "youtube":
        return fetch_youtube_sources(link["key"])
    details = details if details is not None else fetch_details(link)
    text = tracklist_from_description(details.get("description") or "")
    return {"description": text} if text else {}


@api.get("/api/sets/{set_id}/status")
def sets_status(set_id: str) -> dict:
    """For each track in a set's tracklist: already in the library, or on the
    wishlist? By name (as the library's In library marks), no Spotify calls."""
    s = next((x for x in sets.all() if x["id"] == set_id), None)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"tracks": _tracks_status(s.get("tracklist") or [])}


class TracksIn(BaseModel):
    tracks: list[dict]  # tracklist lines: artist, title, version, id


@api.post("/api/sets/tracklist-status")
def tracklist_status(req: TracksIn) -> dict:
    """The same for a set that isn't saved (opened from search or For you)."""
    return {"tracks": _tracks_status(req.tracks[:500])}


def _tracks_status(lines: list[dict]) -> list[dict]:
    library = _library_index()
    wished = LibraryIndex(
        [
            {
                "artist": i.get("artist") or "",
                "title": i.get("title"),
                "version": i.get("version"),
                "uri": i["uri"],
            }
            for i in wishlist.all()
            if i.get("kind") != "id" and not i.get("got_at")
        ]
    )
    out = []
    for t in lines:
        artist = t.get("artist") or ""
        track = {
            "artists": split_artists(artist) or [artist],
            "title": t.get("title") or "",
            "version": t.get("version") or "",
        }
        known = not t.get("id")
        # The wish it is, so a Soulseek download from the set counts for it.
        wish = (wished.find(track) or [{}])[0].get("uri") if known else None
        out.append(
            {
                "owned": known and bool(library and library.owns(track)),
                "wished": bool(wish),
                "wish": wish,
                "watched": bool(wish) and sk.soulseek_found.watched(wish),
            }
        )
    return out


@api.get("/api/track/sets")
def track_sets(artist: str, title: str, version: str = "") -> dict:
    """The saved sets a track was played in (by name, as their tracklists
    have it): the set, the track's number and when it plays. An extended cut
    counts as the shorter one the tracklist may list."""
    rows = [
        {**t, "set": s, "pos": i}
        for s in sets.all()
        for i, t in enumerate(s.get("tracklist") or [])
        if not t["id"]
    ]
    index = LibraryIndex(rows)
    track = {"artists": split_artists(artist) or [artist], "title": title, "version": version}
    found = index.find(track) or index.find({**track, "version": shorter_cut(_version(version))})
    seen, out = set(), []
    library = _library_index() if found else None
    for r in found:
        key = (r["set"]["id"], r["n"])
        if key in seen:
            continue
        seen.add(key)
        s = r["set"]
        tracks = s.get("tracklist") or []
        # What was played around it: the tracks before and after (other
        # numbers), and with it (same number: a mashup or "w/").
        before = [t for t in tracks[: r["pos"]] if t["n"] != r["n"]]
        after = [t for t in tracks[r["pos"] + 1 :] if t["n"] != r["n"]]
        out.append(
            {
                "id": s["id"],
                "title": s["title"],
                "platform": s["platform"],
                "image": s.get("image"),
                "n": r["n"],
                "at": r["at"],
                "before": _brief(before[-1], library) if before else None,
                "after": _brief(after[0], library) if after else None,
                "with": [
                    _brief(t, library)
                    for i, t in enumerate(tracks)
                    if t["n"] == r["n"] and i != r["pos"]
                ],
            }
        )
    return {"sets": out}


def _brief(t: dict, library: LibraryIndex | None) -> dict:
    """A tracklist entry, as a neighbour of another, with whether it's owned."""
    track = {
        "artists": split_artists(t["artist"]) or [t["artist"]],
        "title": t["title"],
        "version": t["version"],
    }
    return {
        "artist": t["artist"],
        "title": t["title"],
        "version": t["version"],
        "id": t["id"],
        "owned": not t["id"] and bool(library and library.owns(track)),
    }


@api.post("/api/sets/{set_id}/sources")
def sets_sources(set_id: str) -> dict:
    """Look on a set's page again for the tracklists it offers (chapters,
    description, a top comment). The one shown stays the user's choice."""
    s = next((x for x in sets.all() if x["id"] == set_id), None)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    try:
        found = _page_sources(s)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail="couldn't reach the site; try again later"
        ) from exc
    return {"set": sets.set_sources(set_id, found)}


class SetTracklistIn(BaseModel):
    text: str
    url: str | None = None
    # "custom": typed, pasted or edited by the user; "1001": a 1001Tracklists import.
    source: Literal["custom", "1001"] = "custom"


@api.put("/api/sets/{set_id}/tracklist")
def sets_tracklist(set_id: str, req: SetTracklistIn) -> dict:
    url = (req.url or "").strip() or None
    if url and not re.match(r"^https?://\S+$", url):
        raise HTTPException(status_code=400, detail="the tracklist link must be a web address")
    s = sets.set_tracklist(set_id, text=req.text, url=url, source=req.source)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


class SourceIn(BaseModel):
    source: Literal["1001", "chapters", "description", "comment", "custom"]


@api.put("/api/sets/{set_id}/tracklist/source")
def sets_tracklist_source(set_id: str, req: SourceIn) -> dict:
    """Show the set's tracklist from another source it has."""
    try:
        s = sets.select_source(set_id, req.source)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="no tracklist from there yet") from exc
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


class FavoriteIn(BaseModel):
    favorite: bool


@api.put("/api/sets/{set_id}/favorite")
def sets_favorite(set_id: str, req: FavoriteIn) -> dict:
    s = sets.set_favorite(set_id, req.favorite)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


class PositionIn(BaseModel):
    at: float
    duration: float | None = None  # the set's length, when the player knows it


@api.put("/api/sets/{set_id}/position")
def sets_position(set_id: str, req: PositionIn) -> Response:
    """Remember where the user got to, so the set resumes there."""
    if not sets.set_position(set_id, req.at, duration=req.duration):
        raise HTTPException(status_code=404, detail="no such set")
    return Response(status_code=204)


@api.delete("/api/sets/{set_id}")
def sets_remove(set_id: str) -> Response:
    if not sets.remove(set_id):
        raise HTTPException(status_code=404, detail="no such set")
    return Response(status_code=204)


# ---- Feedback ------------------------------------------------------------------
# The window sends tester reports to the form service itself (its free tier only
# takes browser submissions); it must reserve a slot here first.

feedback_throttle = FeedbackThrottle()


@api.post("/api/feedback/reserve")
def feedback_reserve() -> JSONResponse:
    allowed, wait = feedback_throttle.reserve()
    if allowed:
        return JSONResponse({"allowed": True})
    return JSONResponse(
        {"allowed": False, "retry_after": wait},
        status_code=429,
        headers={"Retry-After": str(wait)},
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--port", type=int, default=int(os.environ.get("DJ_AGENT_API_PORT", "8766"))
    )
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    import uvicorn

    uvicorn.run(api, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
