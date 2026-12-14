"""The wishlist: tracks the user wants and doesn't have yet (adding, looking
them up on Deezer, matching pasted tracklists, arrivals in the folders), as a
router the server includes. Its store is in api/shared.py."""

from __future__ import annotations

import re
import threading
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from api import shared
from api import soulseek_routes as sk
from dj_agent.config import (
    load_config,
)
from dj_agent.library import (
    FilesystemLibrary,
)
from dj_agent.match import LibraryIndex, normalize
from dj_agent.metadata import lookup
from dj_agent.spotify import (
    RateLimited,
)
from dj_agent.suggestions import split_artists
from dj_agent.tracklist import find_url, parse_tracklist, tracklist_title
from dj_agent.wishlist import find_in_catalogue

router = APIRouter()


# ---- Wishlist ---------------------------------------------------------------------
# Tracks the user wants and doesn't have yet; the app's own wishlist.json.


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


@router.get("/api/wishlist")
def wishlist_items() -> dict:
    """The wishlist, after checking the folders for wished-for tracks that have
    arrived (each wish's `arrival`, until the user reviews it)."""
    shared.wishlist.check(_wishlist_files())
    # A wish downloaded from its own Soulseek button: the user picked that file
    # for it, so when it turns up it's got, with no "check it's right" review.
    for i in shared.wishlist.all():
        if i.get("arrival") and not i.get("got_at"):
            found = sk.soulseek_found.get(i["uri"]) or {}
            if found.get("download"):
                shared.wishlist.confirm(i["uri"])
    items = shared.wishlist.all()
    _link_to_sets(items)
    _sets_playing(items)
    if load_config().features.get("soulseek"):
        # Watched on Soulseek, and when it was first found there. A download
        # started for it is shown from the download log
        # (/api/soulseek/transfers, by the wish's uri).
        for i in items:
            found = sk.soulseek_found.get(i["uri"])
            if found:
                i["soulseek"] = {k: v for k, v in found.items() if k != "download"}
    return {"items": items}


def _link_to_sets(items: list[dict]) -> None:
    """For wishes added from a tracklist: the saved set it belongs to (same
    tracklist link or name) and when the track plays in it (`from_set`), so the
    wishlist can play that moment for context."""
    saved = shared.sets.all()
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
        for s in shared.sets.all()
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
    items = shared.wishlist.all()
    _link_to_sets(items)
    return [
        i for i in items if (i.get("from_set") or {}).get("id") == set_id and not i.get("got_at")
    ]


@router.get("/api/sets/{set_id}/wishes")
def set_wishes_count(set_id: str) -> dict:
    return {"count": len(_set_wishes(set_id))}


@router.delete("/api/sets/{set_id}/wishes")
def set_wishes_clear(set_id: str) -> dict:
    """Take every wish from this set off the wishlist (ones already got stay)."""
    removed = sum(1 for i in _set_wishes(set_id) if shared.wishlist.remove(i["uri"]))
    return {"removed": removed}


@router.post("/api/wishlist/confirm")
def wishlist_confirm(req: UriIn) -> dict:
    item = shared.wishlist.confirm(req.uri)
    if not item:
        raise HTTPException(status_code=404, detail="nothing to confirm")
    return {"item": item}


@router.post("/api/wishlist/reject")
def wishlist_reject(req: UriIn) -> dict:
    item = shared.wishlist.reject(req.uri)
    if not item:
        raise HTTPException(status_code=404, detail="nothing to reject")
    shared.wishlist.check(_wishlist_files())  # another file may be the right one
    return {"item": item}


class WishIn(BaseModel):
    track: dict
    source: dict | None = None  # e.g. the playlist it was added from


@router.post("/api/wishlist")
def wishlist_add(req: WishIn) -> JSONResponse:
    if not _is_catalogue_track(req.track):
        raise HTTPException(status_code=400, detail="a wish needs a Deezer or Spotify track")
    item, added = shared.wishlist.add(req.track, source=req.source)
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


@router.post("/api/wishlist/bulk")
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
    added = shared.wishlist.add_many(req.tracks, source=source) if req.tracks else 0
    if req.ids:
        added += shared.wishlist.add_ids(req.ids, source=source)
    if req.unmatched:
        added += shared.wishlist.add_unmatched(req.unmatched, source=source)
    if req.remixes:
        added += shared.wishlist.add_remixes(req.remixes, source=source)
    return {"added": added}


class TracklistIn(BaseModel):
    text: str


@router.post("/api/wishlist/tracklist/parse")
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


@router.post("/api/wishlist/tracklist/match")
def wishlist_tracklist_match(req: TracklistLineIn) -> dict:
    """One tracklist line looked up on Spotify (the exact cut, else the
    original), and whether it's already owned or wished for. The window calls
    this line by line, so a long Spotify wait goes back to it as a 429 rather
    than holding the request."""
    client = shared.public_client() if req.service == "spotify" else shared.catalogue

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
    owned = bool(wanted) and bool((idx := shared.library_index()) and idx.owns(wanted))
    return {
        "match": match,
        "kind": entry["match"],
        "owned": owned,
        "wished": bool(wanted) and shared.wishlist.wished(wanted),
        "swapped": swapped,
    }


# Written wishes (tracklist lines not found then) looked up again on Deezer:
# the same cut becomes that track, else the original's cover is used.
_lookup_state: dict = {"running": False, "result": None, "error": None}
_lookup_lock = threading.Lock()


def _run_wishlist_lookup() -> None:
    try:
        result = find_in_catalogue(
            shared.wishlist, shared.catalogue.search_tracks, renamed=sk.soulseek_found.rename
        )
        _lookup_state.update(running=False, result=result)
    except Exception as exc:
        _lookup_state.update(running=False, error=str(exc) or "the lookup failed")


@router.post("/api/wishlist/lookup", status_code=202)
def wishlist_lookup() -> dict:
    """Start looking written wishes up on Deezer (one run at a time)."""
    with _lookup_lock:
        if not _lookup_state["running"]:
            _lookup_state.update(running=True, result=None, error=None)
            threading.Thread(target=_run_wishlist_lookup, daemon=True).start()
    return dict(_lookup_state)


@router.get("/api/wishlist/lookup")
def wishlist_lookup_state() -> dict:
    return {**_lookup_state, "waiting": len(shared.wishlist.written_without_cover())}


@router.post("/api/wishlist/remove")
def wishlist_remove(req: UriIn) -> dict:
    if not shared.wishlist.remove(req.uri):
        raise HTTPException(status_code=404, detail="not on the wishlist")
    return {"removed": req.uri}
