"""Soulseek routes (feature flag "soulseek").

The app runs its own slskd (dj_agent/slskd_runtime.py), signed in with the
user's Soulseek account; the window embeds slskd's own web app. The server
includes `router`, sets `wishes`, and calls start_background/stop_background.
"""

from __future__ import annotations

import atexit
import contextlib
import threading
import time
from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from api import shared
from dj_agent import soulseek
from dj_agent.config import DEFAULT_CONFIG_PATH, load_config
from dj_agent.downloads import DownloadLog, ProgressWatch, TabDownloads, file_name
from dj_agent.library import _parse_filename
from dj_agent.metadata import lookup
from dj_agent.slskd_runtime import SlskdRuntime
from dj_agent.soulseek_batch import SetSearch, SetSearches
from dj_agent.soulseek_watch import (
    FoundStore,
    SearchCache,
    SoulseekWatcher,
    rank_results,
    ranked_results,
)

router = APIRouter()

# The wishlist, for the watcher (set by the server).
wishes: Callable[[], list[dict]] = list


slskd_settings_path = soulseek.DEFAULT_SETTINGS_PATH
slskd = SlskdRuntime(Path(DEFAULT_CONFIG_PATH).parent / "slskd")
_slskd_error: str | None = None


def _soulseek_on() -> None:
    if not load_config().features.get("soulseek"):
        raise HTTPException(
            status_code=404, detail="Soulseek is turned off (Settings → Experimental)"
        )


def downloads_target() -> str | None:
    """Where Soulseek downloads end up: the chosen folder, else Staging."""
    return (
        soulseek.load_settings(slskd_settings_path).get("downloads") or load_config().staging_path
    )


def shared_folder() -> str | None:
    """The folder shared on Soulseek (None: nothing). Older settings' "share my
    library" tick counts as the library."""
    s = soulseek.load_settings(slskd_settings_path)
    if "share" in s:
        return s["share"]
    return load_config().library_path if s.get("share_library") else None


def slskd_inbox() -> Path:
    """Where slskd saves finished downloads before they're moved in, flat."""
    return slskd.app_dir / "downloads"


soulseek_arrivals = soulseek.ArrivalLog(Path(DEFAULT_CONFIG_PATH).parent / "soulseek_arrivals.json")


search_cache = SearchCache()


def _ranking() -> dict:
    """How to rank results: the user's preferred format, and Extended Mixes
    first or not (Settings, onboarding)."""
    cfg = load_config()
    return {"prefer": cfg.preferred_format, "extended": cfg.prefer_extended}


download_log = DownloadLog(Path(DEFAULT_CONFIG_PATH).parent / "downloads.json")
# Stuck: still waiting in the peer's queue after STUCK_WAITING seconds, or no
# new bytes for STUCK_STALLED once it's coming in. The window then offers to
# find another file (which cancels this one) or to cancel it.
progress_watch = ProgressWatch()
tab_downloads = TabDownloads()
STUCK_WAITING = 180
STUCK_STALLED = 90


def _now() -> float:
    return time.time()


def _collect_once(inbox: Path, target: str, *, now: float | None = None) -> None:
    """Move finished downloads in (just the file) and remember they're from
    Soulseek, for Staging's tag, and which download each was."""
    now = time.time() if now is None else now
    moved = soulseek.collect_named(inbox, target)
    soulseek_arrivals.add([t for _, t in moved], now)
    download_log.landed(moved, now)


def _adopt_once(*, now: float | None = None) -> None:
    """Put downloads started on the Soulseek page on the Downloads panel too,
    the track read from the file's name (for its title and Find another;
    Staging reads the details from its tags once it's in)."""
    client = _running_client()
    if client is None:
        return
    try:
        users = client.downloads()
    except Exception:
        return
    sizes = {
        (u.get("username", ""), f.get("filename", "")): f.get("size") or 0
        for u in users
        for d in u.get("directories") or []
        for f in d.get("files") or []
    }
    for username, filename in tab_downloads.new(list(sizes)):
        if download_log.knows(username, filename):
            continue
        t = _parse_filename(Path(file_name(filename)).stem)
        want = {"artist": t.artist, "title": t.title, "version": t.version or ""}
        download_log.add(username, filename, sizes[(username, filename)], want, now=now or _now())


def _collect_downloads(stop: threading.Event) -> None:
    """Every few seconds, follow downloads started on the Soulseek page and
    move finished downloads in as just the file."""
    while not stop.wait(3.0):
        if not slskd.running():
            continue
        _adopt_once()
        target = downloads_target()
        if target:
            with contextlib.suppress(OSError):
                _collect_once(slskd_inbox(), target)


def start_slskd() -> None:
    """(Re)start slskd with the saved sign-in, if Soulseek is on and set up."""
    global _slskd_error
    cfg = load_config()
    s = soulseek.load_settings(slskd_settings_path)
    if not cfg.features.get("soulseek") or not s.get("username"):
        slskd.stop()
        return
    downloads = downloads_target()
    if not downloads:
        _slskd_error = "choose a Staging folder first: downloads go there"
        return
    try:
        slskd.start(
            username=s["username"],
            password=s["password"],
            # Just the file (default): slskd saves into the app's inbox and the
            # collector moves each finished file in. Else slskd's own folders.
            downloads=downloads if s.get("keep_folders") else str(slskd_inbox()),
            share=shared_folder(),
        )
        # A first start on Windows can be slow (the virus scanner checks slskd).
        _slskd_error = None if slskd.wait_ready(timeout=60.0) else _didnt_start()
        if _slskd_error is None and not s.get("keep_folders"):
            with contextlib.suppress(Exception):  # earlier downloads: tag them too
                soulseek.backfill_arrivals(soulseek_arrivals, _client().downloads(), downloads)
    except FileNotFoundError:
        _slskd_error = "this build doesn't include Soulseek"


def _didnt_start() -> str:
    """Why slskd didn't start, from its log, for Settings to show."""
    if slskd.running():
        return (
            "Soulseek is taking a long time to start. It may still come up: check back in a minute."
        )
    reason = slskd.failure_reason()
    if reason:
        return f"Soulseek didn't start: {reason} (log: {slskd.log_path})"
    return f"Soulseek didn't start (log: {slskd.log_path})"


_slskd_stop = threading.Event()
soulseek_found = FoundStore(Path(DEFAULT_CONFIG_PATH).parent / "soulseek_found.json")


def _watch_client():
    """slskd, if Soulseek is on, running and signed in; else None."""
    if not load_config().features.get("soulseek") or not slskd.running() or not slskd.base_url:
        return None
    client = soulseek.SlskdClient(slskd.base_url, slskd.api_key or "")
    try:
        return client if client.server().get("isLoggedIn") else None
    except Exception:
        return None


def _blocked() -> set[str]:
    """Soulseek users whose files are never offered (Settings)."""
    return soulseek.blocked_users(slskd_settings_path)


def _watcher() -> SoulseekWatcher:
    return SoulseekWatcher(
        soulseek_found, wishes=lambda: wishes(), client=_watch_client, blocked=_blocked
    )


def start_background() -> None:
    """At sidecar start: slskd, the download collector and the watcher."""
    threading.Thread(target=start_slskd, daemon=True).start()
    threading.Thread(target=_collect_downloads, args=(_slskd_stop,), daemon=True).start()
    threading.Thread(target=_watcher().run, args=(_slskd_stop,), daemon=True).start()


def stop_background() -> None:
    _slskd_stop.set()
    slskd.stop()


atexit.register(slskd.stop)


def _client() -> soulseek.SlskdClient:
    if not slskd.running() or not slskd.base_url:
        raise HTTPException(status_code=409, detail=_slskd_error or "Soulseek isn't running")
    return soulseek.SlskdClient(slskd.base_url, slskd.api_key or "")


@router.get("/api/soulseek/status")
def soulseek_status() -> dict:
    """Signed in as whom, running, and slskd's Soulseek connection."""
    _soulseek_on()
    s = soulseek.load_settings(slskd_settings_path)
    server_state = None
    if slskd.running() and slskd.base_url:
        try:
            server_state = _client().server()
        except Exception:
            server_state = None
    global _slskd_error
    if _slskd_error and server_state is not None:
        _slskd_error = None  # a slow start that came up after all
    connected = bool(server_state and server_state.get("isLoggedIn"))
    error = _slskd_error
    if not error and not connected and slskd.running() and slskd.login_rejected():
        error = (
            "Soulseek turned down this name and password. If you've used Soulseek "
            "before, check the password; if not, the name is someone else's: "
            "sign out and pick another."
        )
    return {
        "signed_in_as": s.get("username"),
        # The shared folder (None: sharing nothing; some peers then refuse).
        "sharing": shared_folder(),
        # A chosen folder, or None: the Staging folder.
        "downloads": s.get("downloads"),
        # Keep the sharer's folders (else just the file).
        "keep_folders": bool(s.get("keep_folders")),
        # Users whose files are never offered.
        "blocked": sorted(s.get("blocked") or []),
        "running": slskd.running(),
        "connected": connected,
        "error": error,
    }


class SoulseekSignInIn(BaseModel):
    username: str
    password: str


@router.put("/api/soulseek/settings")
def soulseek_save(req: SoulseekSignInIn) -> dict:
    """Save the Soulseek sign-in and (re)start slskd with it."""
    _soulseek_on()
    try:
        soulseek.save_settings(req.username, req.password, path=slskd_settings_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    start_slskd()
    return soulseek_status()


class SoulseekShareIn(BaseModel):
    folder: str | None = None


@router.put("/api/soulseek/share")
def soulseek_share(req: SoulseekShareIn) -> dict:
    """Share a folder with other Soulseek users (None: stop); restarts slskd."""
    _soulseek_on()
    try:
        soulseek.set_share(req.folder, path=slskd_settings_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    start_slskd()
    return soulseek_status()


class SoulseekDownloadsIn(BaseModel):
    folder: str | None = None
    keep_folders: bool = False


@router.put("/api/soulseek/downloads")
def soulseek_downloads(req: SoulseekDownloadsIn) -> dict:
    """Where Soulseek saves downloads (None: the Staging folder); restarts slskd."""
    _soulseek_on()
    try:
        soulseek.set_downloads(req.folder, keep_folders=req.keep_folders, path=slskd_settings_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    start_slskd()
    return soulseek_status()


class BlockedIn(BaseModel):
    username: str
    blocked: bool = True


@router.put("/api/soulseek/blocked")
def soulseek_blocked(req: BlockedIn) -> dict:
    """Block a Soulseek user (their files are left out of every search, Download
    set and the daily check) or unblock them. The whole list comes back."""
    _soulseek_on()
    try:
        s = soulseek.set_blocked(req.username, req.blocked, path=slskd_settings_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"blocked": s["blocked"]}


class WatchIn(BaseModel):
    uri: str
    on: bool


@router.put("/api/soulseek/watch")
def soulseek_watch(req: WatchIn) -> dict:
    """Mark a wish to be checked on Soulseek every day (or stop)."""
    _soulseek_on()
    return soulseek_found.watch(req.uri, req.on)


class WatchTrackIn(BaseModel):
    artist: str
    title: str
    version: str = ""
    # Where it was found (e.g. the saved set), kept on a new wish.
    source: dict | None = None


@router.post("/api/soulseek/watch-track")
def soulseek_watch_track(req: WatchTrackIn) -> dict:
    """Watch a track that may not be on the wishlist yet: its wish (the same
    cut already wished for, else added: the Deezer track if it's the exact cut,
    else as written), marked to be checked on Soulseek every day."""
    _soulseek_on()
    if not req.artist.strip() or not req.title.strip():
        raise HTTPException(status_code=400, detail="a track needs an artist and a title")
    want = {"artist": req.artist, "title": req.title, "version": req.version}
    wish = shared.wishlist.find(want)
    if wish is None:
        entry: dict = {}
        with contextlib.suppress(Exception):  # Deezer unreachable: as written
            entry = lookup(want, shared.catalogue.search_tracks)
        if entry.get("match") == "exact" and entry.get("spotify"):
            wish, _ = shared.wishlist.add(entry["spotify"], source=req.source)
        else:
            wish = shared.wishlist.add_manual(want, source=req.source)
    return {"uri": wish["uri"], "found": soulseek_found.watch(wish["uri"], True)}


@router.delete("/api/soulseek/settings")
def soulseek_sign_out() -> dict:
    """Forget the sign-in and stop slskd."""
    _soulseek_on()
    Path(slskd_settings_path).unlink(missing_ok=True)
    slskd.stop()
    return soulseek_status()


@router.get("/api/soulseek/web")
def soulseek_web() -> dict:
    """slskd's web app address and a sign-in token, for the Soulseek page."""
    _soulseek_on()
    client = _client()
    user, password = slskd.web_login or ("", "")
    try:
        token = client.web_token(user, password)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Soulseek isn't answering") from exc
    return {"url": slskd.base_url, "token": token}


class WantIn(BaseModel):
    artist: str
    title: str
    version: str = ""
    # The wish it's for: names the user picked for it before also count.
    uri: str = ""


@router.get("/api/soulseek/search/{search_id}")
def soulseek_search_state(search_id: str) -> dict:
    """How a search is going: peers and files so far (slskd only gives the
    files themselves once it's finished)."""
    _soulseek_on()
    try:
        s = _client().search_state(search_id)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Soulseek isn't answering") from exc
    return {
        "complete": bool(s.get("isComplete")),
        "responses": s.get("responseCount", 0),
        "files": s.get("fileCount", 0),
    }


@router.post("/api/soulseek/search/{search_id}/finish")
def soulseek_search_finish(search_id: str, req: WantIn) -> dict:
    """Stop a search now and return what came in, the wished-for track first."""
    _soulseek_on()
    client = _client()
    try:
        client.stop_search(search_id)
        responses = client.results(search_id, timeout=6.0)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Soulseek isn't answering") from exc
    with contextlib.suppress(Exception):
        client.delete_search(search_id)
    responses = soulseek.drop_blocked(responses, _blocked())
    aliases = soulseek_found.aliases(req.uri) if req.uri else []
    want = req.model_dump()
    results = ranked_results(want, responses, aliases, **_ranking())[:200]
    search_cache.put(want, results, time.time())
    if req.uri:  # matches from earlier searches for this wish come back too
        soulseek_found.remember_results(req.uri, results, time.time())
        results = soulseek_found.with_earlier(req.uri, results)
    return {"results": results}


@router.get("/api/soulseek/cached")
def soulseek_cached(artist: str, title: str, version: str = "", uri: str = "") -> dict:
    """The last hour's search for these words, ranked again (the preferred
    format may have changed): shown on opening, instead of searching again."""
    _soulseek_on()
    want = {"artist": artist, "title": title, "version": version}
    results, at = search_cache.get(want, time.time())
    if results is None:
        return {"results": None, "at": None}
    results = rank_results(results, **_ranking())
    if uri:
        results = soulseek_found.with_earlier(uri, results)
    return {"results": soulseek.drop_blocked(results, _blocked()), "at": at}


class SlskdDownloadIn(BaseModel):
    username: str
    filename: str
    size: int
    # The wish it's for: its row then shows the download's progress.
    uri: str | None = None
    # Not recognised as the track, but chosen: learn its name for the wish.
    picked_other: bool = False
    # A stuck download (its id in the Downloads panel) this one replaces: it's
    # cancelled in slskd and taken off the panel once this one is queued.
    replaces: str | None = None
    # The track it's meant to be, and the saved set it was found from, for
    # the Downloads panel.
    artist: str = ""
    title: str = ""
    version: str = ""
    set_id: str | None = None


@router.post("/api/soulseek/download", status_code=202)
def soulseek_download(req: SlskdDownloadIn) -> dict:
    """Download a file from a peer (into the app's inbox, then moved in)."""
    _soulseek_on()
    client = _client()
    # Logged before slskd is asked, so the collector, finding it in slskd's
    # list, knows it's the app's own and not one from the Soulseek page.
    on_its_way = {d["id"] for d in download_log.items()}
    logged = download_log.add(
        req.username,
        req.filename,
        req.size,
        {"artist": req.artist, "title": req.title, "version": req.version},
        uri=req.uri,
        set_id=req.set_id,
        now=_now(),
    )
    try:
        client.download(req.username, req.filename, req.size)
    except Exception as exc:
        if logged["id"] not in on_its_way:  # (a repeat keeps the one on its way)
            download_log.forget(logged["id"])
        raise HTTPException(status_code=502, detail="Soulseek refused the download") from exc
    if req.uri:
        soulseek_found.downloading(
            req.uri, req.username, req.filename, time.time(), picked_other=req.picked_other
        )
    if req.replaces:
        old = next((d for d in download_log.items() if d["id"] == req.replaces), None)
        if old and not old.get("path"):
            _cancel_in_slskd(old["username"], old["filename"])
        download_log.dismiss(req.replaces)
    return {"queued": True}


@router.get("/api/soulseek/transfers")
def soulseek_transfers() -> dict:
    """Downloads started in the app, newest first: queued / downloading
    (percent) / failed / done (being moved in) in slskd, then "arrived" (in
    Staging, at `path`), "approved" (in the library) or "gone" (removed from
    Staging by hand)."""
    _soulseek_on()
    states = download_states()
    out = []
    for d in download_log.items():
        if d.get("approved_at"):
            d["state"] = "approved"
        elif d.get("path"):
            d["state"] = "arrived" if Path(d["path"]).exists() else "gone"
        else:
            d.update(states.get((d["username"], d["filename"]), {"state": "unknown"}))
            got = d.pop("bytes", 0)
            if d["state"] in ("queued", "downloading"):
                stalled = progress_watch.stalled(
                    d["id"], got, started_at=d.get("started_at") or _now(), now=_now()
                )
                limit = STUCK_WAITING if d["state"] == "queued" else STUCK_STALLED
                d["stuck"] = stalled > limit
        out.append(d)
    return {"downloads": out}


@router.delete("/api/soulseek/transfers/{download_id}", status_code=204)
def soulseek_transfer_dismiss(download_id: str) -> Response:
    """Take a download off the Downloads panel (the file stays where it is)."""
    _soulseek_on()
    if not download_log.dismiss(download_id):
        raise HTTPException(status_code=404, detail="no such download")
    return Response(status_code=204)


@router.post("/api/soulseek/transfers/{download_id}/cancel", status_code=204)
def soulseek_transfer_cancel(download_id: str) -> Response:
    """Stop a download in slskd and take it off the Downloads panel."""
    _soulseek_on()
    d = next((x for x in download_log.items() if x["id"] == download_id), None)
    if d is None:
        raise HTTPException(status_code=404, detail="no such download")
    if not d.get("path"):
        _cancel_in_slskd(d["username"], d["filename"])
    download_log.dismiss(download_id)
    return Response(status_code=204)


def _cancel_in_slskd(username: str, filename: str) -> None:
    """Cancel a download in slskd, if it's running and still has it."""
    client = _running_client()
    if client is None:
        return
    with contextlib.suppress(Exception):
        client.cancel_download(username, filename)


def _running_client() -> soulseek.SlskdClient | None:
    """slskd, if it's running (no error if not)."""
    if not slskd.running() or not slskd.base_url:
        return None
    return soulseek.SlskdClient(slskd.base_url, slskd.api_key or "")


def download_states() -> dict[tuple[str, str], dict]:
    """slskd's downloads by (peer, file), as queued/downloading/done/failed."""
    client = _running_client()
    if client is None:
        return {}
    try:
        users = client.downloads()
    except Exception:
        return {}
    return {
        (u.get("username", ""), f.get("filename", "")): {
            **soulseek.download_state(f),
            # For telling a stuck download (ProgressWatch), and where it is
            # in the peer's queue.
            "bytes": f.get("bytesTransferred") or 0,
            **({"queue_place": f["placeInQueue"]} if f.get("placeInQueue") else {}),
        }
        for u in users
        for d in u.get("directories") or []
        for f in d.get("files") or []
    }


@router.post("/api/soulseek/search")
def soulseek_search(req: WantIn) -> dict:
    """Start a search in slskd; the window opens it on the Soulseek page."""
    _soulseek_on()
    try:
        return {"id": _client().start_search(req.model_dump())}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Soulseek isn't answering") from exc


# "Download set": the best file for each of a set's tracks (dj_agent/soulseek_batch.py).
set_searches = SetSearches()


class SetSearchIn(BaseModel):
    tracks: list[WantIn]


@router.post("/api/soulseek/set-search")
def soulseek_set_search(req: SetSearchIn) -> dict:
    """Start finding the best file for each track, in the background; the
    window reads how it's going by its id. Searches only: nothing downloads."""
    _soulseek_on()
    job = SetSearch(
        [t.model_dump() for t in req.tracks],
        client=lambda: _watch_client(),
        ranking=_ranking,
        cache=search_cache,
        found=soulseek_found,
        blocked=_blocked,
        have=_have_track,
    )
    return {"id": set_searches.add(job)}


def _have_track(track: dict) -> bool:
    """In the library or waiting in Staging (an acapella's original, before
    Download set falls back to it)."""
    from dj_agent.suggestions import split_artists

    artist = track.get("artist") or ""
    t = {
        "artists": split_artists(artist) or [artist],
        "title": track.get("title") or "",
        "version": track.get("version") or "",
    }
    return any(
        idx and idx.owns(t) for idx in (shared.library_index(), shared.library_index("staging"))
    )


@router.get("/api/soulseek/set-search/{job_id}")
def soulseek_set_search_state(job_id: str) -> dict:
    """Each track's state (waiting / searching / done / failed / cancelled),
    with its best file once found, in the order asked."""
    _soulseek_on()
    job = set_searches.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="no such search")
    return job.state()


@router.delete("/api/soulseek/set-search/{job_id}", status_code=204)
def soulseek_set_search_cancel(job_id: str) -> Response:
    """Stop it: tracks not yet searched aren't."""
    _soulseek_on()
    if not set_searches.cancel(job_id):
        raise HTTPException(status_code=404, detail="no such search")
    return Response(status_code=204)
