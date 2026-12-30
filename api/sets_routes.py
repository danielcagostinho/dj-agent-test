"""Saved sets (YouTube/SoundCloud mixes, their tracklists, crates, resume
positions) and For you (sets by the user's artists): the routes, as a router
the server includes. The stores they share with other routes are in
api/shared.py."""

from __future__ import annotations

import contextlib
import logging
import re
import threading
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from api import shared
from api import soulseek_routes as sk
from dj_agent.config import (
    load_config,
)
from dj_agent.library import (
    FilesystemLibrary,
)
from dj_agent.match import LibraryIndex, _version, normalize, shorter_cut
from dj_agent.sets import (
    SearchBusy,
    fetch_details,
    fetch_youtube_sources,
    parse_set_url,
    search_youtube,
    tracklist_from_description,
    tracklist_link,
)
from dj_agent.shared_tracklists import (
    auto_links,
    fetch_shared,
    lookup_matches,
    save_matches,
    share_tracklist,
)
from dj_agent.suggestions import ForYouStore, rank_artists, split_artists
from dj_agent.tracklist import parse_tracklist, tracklist_title

router = APIRouter()
log = logging.getLogger(__name__)


def _later(work) -> None:
    threading.Thread(target=work, daemon=True).start()


def _share(set_id: str) -> None:
    """Send this tester's version of the set to the proxy, in the background
    (an edit or a linked row is shared automatically; failing is only logged)."""
    payload = shared.sets.share_payload(set_id)
    if not payload:
        return

    def send():
        try:
            share_tracklist(*payload)
        except Exception as exc:  # offline, signed out, …
            log.info("couldn't share the tracklist: %s", exc)

    _later(send)


# ---- Saved sets ----------------------------------------------------------------
# YouTube / SoundCloud mixes the user keeps to listen back to; the app's own
# sets.json. Details come from the sites' public oEmbed.


@router.get("/api/sets")
def sets_all() -> dict:
    return {"sets": shared.sets.all(), "crates": shared.sets.crates()}


class CrateIn(BaseModel):
    name: str


@router.post("/api/sets/crates")
def sets_add_crate(req: CrateIn) -> dict:
    try:
        return {"crate": shared.sets.add_crate(req.name)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/api/sets/crates/{crate_id}")
def sets_rename_crate(crate_id: str, req: CrateIn) -> dict:
    try:
        crate = shared.sets.rename_crate(crate_id, req.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not crate:
        raise HTTPException(status_code=404, detail="no such crate")
    return {"crate": crate}


@router.delete("/api/sets/crates/{crate_id}")
def sets_remove_crate(crate_id: str) -> Response:
    """Deletes the crate only; its sets stay saved."""
    if not shared.sets.remove_crate(crate_id):
        raise HTTPException(status_code=404, detail="no such crate")
    return Response(status_code=204)


class SetCratesIn(BaseModel):
    crates: list[str]


@router.put("/api/sets/{set_id}/crates")
def sets_set_crates(set_id: str, req: SetCratesIn) -> dict:
    s = shared.sets.set_crates(set_id, req.crates)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


# ---- For you: sets by the user's artists -----------------------------------------

for_you = ForYouStore()
FOR_YOU_ARTISTS = 8


@router.get("/api/sets/for-you")
def sets_for_you() -> dict:
    """The user's artists (library, wishlist, saved sets' tracklists; pinned
    first, hidden never) and sets of theirs on YouTube they haven't saved."""
    cfg = load_config()
    library = []
    if cfg.library_path and Path(cfg.library_path).is_dir():
        library = [t.track.artist for t in FilesystemLibrary(cfg.library_path).owned()]
    wished = [i.get("artist") or "" for i in shared.wishlist.all() if i.get("kind") != "id"]
    saved = shared.sets.all()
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


@router.post("/api/sets/for-you/artist")
def sets_for_you_artist(req: ArtistPrefIn) -> dict:
    if req.action not in {"pin", "unpin", "hide", "unhide"} or not req.name.strip():
        raise HTTPException(status_code=400, detail="pin, unpin, hide or unhide an artist")
    for_you.set_artist(req.name.strip()[:100], req.action)
    return for_you.preferences()


class DismissIn(BaseModel):
    id: str


@router.post("/api/sets/for-you/dismiss")
def sets_for_you_dismiss(req: DismissIn) -> Response:
    """Don't suggest this video again."""
    for_you.dismiss(req.id[:20])
    return Response(status_code=204)


YT_SEARCH_TTL = 86_400  # YouTube searches are expensive: keep answers a day


@router.get("/api/sets/search")
def sets_search(q: str) -> JSONResponse:
    """YouTube videos to save as sets. Cached on disk for a day (as well as at
    the proxy): each YouTube search costs a lot of the shared daily allowance."""
    query = " ".join(q.split()).lower()[:200]
    if not query:
        raise HTTPException(status_code=400, detail="search for something")
    # "n=50": answers kept from when the proxy asked YouTube for 10 aren't reused.
    key = f"/yt/search?q={query}&n=50"
    items = (shared.catalogue_cache.get(key) or {}).get("items")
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
        shared.catalogue_cache.put(key, {"items": items}, YT_SEARCH_TTL)
    for it in items:
        it["url"] = f"https://www.youtube.com/watch?v={it['id']}"
    return JSONResponse({"items": items})


@router.get("/api/sets/preview")
def sets_preview(url: str) -> dict:
    """A set's details and player without saving it, to listen first. `saved`
    is the saved set's id if it's already saved."""
    link = parse_set_url(url)
    if not link:
        raise HTTPException(
            status_code=400, detail="paste a YouTube, SoundCloud or Apple Music album link"
        )
    existing = next(
        (
            s
            for s in shared.sets.all()
            if (s["platform"], s["key"]) == (link["platform"], link["key"])
        ),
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
        },
        "saved": None,
    }


class SetIn(BaseModel):
    url: str


@router.post("/api/sets")
def sets_add(req: SetIn) -> JSONResponse:
    link = parse_set_url(req.url)
    if not link:
        raise HTTPException(
            status_code=400, detail="paste a YouTube, SoundCloud or Apple Music album link"
        )
    existing = next(
        (
            s
            for s in shared.sets.all()
            if (s["platform"], s["key"]) == (link["platform"], link["key"])
        ),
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
    s, added = shared.sets.add(link, details)
    if added:
        # The video's chapters, or the SoundCloud description's tracklist, are
        # often the set's tracklist. Best effort: never fails a save.
        with contextlib.suppress(Exception):
            s = shared.sets.set_sources(s["id"], _page_sources(link, details)) or s
        s = next((x for x in shared.sets.all() if x["id"] == s["id"]), s)
    return JSONResponse({"set": s, "added": added}, status_code=201 if added else 200)


class From1001In(BaseModel):
    text: str
    url: str


@router.post("/api/sets/from-1001")
def sets_from_1001(req: From1001In) -> JSONResponse:
    """Save a tracklist copied from 1001Tracklists (the site's own export, in
    the app's panel) as a set with no player: compared with the library,
    downloaded and sent to Rekordbox like any set. Importing it again updates
    it. The page itself is never fetched."""
    link = tracklist_link(req.url)
    if not link:
        raise HTTPException(status_code=400, detail="that isn't a 1001Tracklists tracklist")
    if not parse_tracklist(req.text):
        raise HTTPException(status_code=400, detail="no tracks in that tracklist")
    title = tracklist_title(req.text) or link["url"]
    s, added = shared.sets.add(
        link, {"title": title[:300], "author": None, "image": None, "embed": None}
    )
    s = shared.sets.set_tracklist(s["id"], text=req.text, url=req.url.strip(), source="1001")
    shared.sets.mark_checked(s["id"])
    if title != link["url"]:
        shared.sets.name_if_unnamed(s["id"], title)
    s = next(x for x in shared.sets.all() if x["id"] == s["id"])
    return JSONResponse({"set": s, "added": added}, status_code=201 if added else 200)


def _page_sources(link: dict, details: dict | None = None) -> dict[str, str]:
    """The tracklists a set's page offers: a YouTube video's chapters,
    description and top comment, or a SoundCloud upload's description."""
    if link["platform"] == "youtube":
        return fetch_youtube_sources(link["key"])
    details = details if details is not None else fetch_details(link)
    if link["platform"] == "apple":  # the album's tracks, timed
        text = details.get("tracklist") or ""
        return {"chapters": text} if text else {}
    text = tracklist_from_description(details.get("description") or "")
    return {"description": text} if text else {}


@router.get("/api/sets/{set_id}/status")
def sets_status(set_id: str) -> dict:
    """For each track in a set's tracklist: already in the library, or on the
    wishlist? By name (as the library's In library marks), no catalogue calls."""
    s = next((x for x in shared.sets.all() if x["id"] == set_id), None)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"tracks": _tracks_status(s.get("tracklist") or [])}


class TracksIn(BaseModel):
    tracks: list[dict]  # tracklist lines: artist, title, version, id


@router.post("/api/sets/tracklist-status")
def tracklist_status(req: TracksIn) -> dict:
    """The same for a set that isn't saved (opened from search or For you)."""
    return {"tracks": _tracks_status(req.tracks[:500])}


# The two placeholders a set's gaps share (one Rekordbox collection entry
# each, repeated in the playlist where the gaps are).
GAP = {"title": "Not downloaded yet", "missing": "track", "file": "Missing.wav"}
UNKNOWN = {"title": "Not out yet, or not identified", "missing": "id", "file": "ID.wav"}


def owned_rows(
    lines: list[dict], library: LibraryIndex, *, missing_dir: Path | None = None
) -> list[dict]:
    """The library rows a tracklist's known tracks are, in its order. With
    `missing_dir`, the gaps keep their places too: each ID line, and each
    track not in the library (once), as one of two placeholders there (silent
    files the caller makes)."""
    out = []
    gaps: set[tuple[str, str, str]] = set()
    for t in lines:
        artist = t.get("artist") or ""
        track = {
            "artists": split_artists(artist) or [artist],
            "title": t.get("title") or "",
            "version": t.get("version") or "",
        }
        if t.get("id"):
            if missing_dir is not None:
                out.append(_placeholder(UNKNOWN, missing_dir))
            continue
        found = library.find(track)[:1]
        if found or missing_dir is None or not track["title"]:
            out.extend(found)
            continue
        key = (normalize(artist), normalize(track["title"]), normalize(track["version"]))
        if key not in gaps:
            gaps.add(key)
            out.append(_placeholder(GAP, missing_dir))
    return out


def _placeholder(kind: dict, missing_dir: Path) -> dict:
    return {
        "path": str(missing_dir / kind["file"]),
        "artist": "",
        "title": kind["title"],
        "version": "",
        "missing": kind["missing"],
    }


def _tracks_status(lines: list[dict]) -> list[dict]:
    library = shared.library_index()
    staging = shared.library_index("staging")
    wished = LibraryIndex(
        [
            {
                "artist": i.get("artist") or "",
                "title": i.get("title"),
                "version": i.get("version"),
                "uri": i["uri"],
            }
            for i in shared.wishlist.all()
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
        mine = (library.find(track) if known and library else None) or [{}]
        out.append(
            {
                "owned": bool(mine[0]),
                # Downloaded, waiting in Staging to be added.
                "staged": known and not mine[0] and bool(staging and staging.owns(track)),
                # The library file it is (the Library can show it).
                "path": mine[0].get("path"),
                "wished": bool(wish),
                "wish": wish,
                "watched": bool(wish) and sk.soulseek_found.watched(wish),
            }
        )
    return out


@router.get("/api/track/sets")
def track_sets(artist: str, title: str, version: str = "") -> dict:
    """The saved sets a track was played in (by name, as their tracklists
    have it): the set, the track's number and when it plays. An extended cut
    counts as the shorter one the tracklist may list."""
    rows = [
        {**t, "set": s, "pos": i}
        for s in shared.sets.all()
        for i, t in enumerate(s.get("tracklist") or [])
        if not t["id"]
    ]
    index = LibraryIndex(rows)
    track = {"artists": split_artists(artist) or [artist], "title": title, "version": version}
    found = index.find(track) or index.find({**track, "version": shorter_cut(_version(version))})
    seen, out = set(), []
    library = shared.library_index() if found else None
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


@router.post("/api/sets/{set_id}/sources")
def sets_sources(set_id: str) -> dict:
    """Look on a set's page again for the tracklists it offers (chapters,
    description, a top comment). The one shown stays the user's choice."""
    s = next((x for x in shared.sets.all() if x["id"] == set_id), None)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    if s["platform"] == "1001":  # no page of its own to look on
        return {"set": s}
    try:
        found = _page_sources(s)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail="couldn't reach the site; try again later"
        ) from exc
    return {"set": shared.sets.set_sources(set_id, found)}


class SetTracklistIn(BaseModel):
    text: str
    url: str | None = None
    # "custom": typed, pasted or edited by the user; "1001": a 1001Tracklists import.
    source: Literal["custom", "1001"] = "custom"


@router.put("/api/sets/{set_id}/tracklist")
def sets_tracklist(set_id: str, req: SetTracklistIn) -> dict:
    url = (req.url or "").strip() or None
    if url and not re.match(r"^https?://\S+$", url):
        raise HTTPException(status_code=400, detail="the tracklist link must be a web address")
    s = shared.sets.set_tracklist(set_id, text=req.text, url=url, source=req.source)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    if req.source == "custom":
        _share(set_id)
    return {"set": s}


class LinkIn(BaseModel):
    key: str
    track: dict | None = None  # a catalogue track; None undoes the link


@router.put("/api/sets/{set_id}/links")
def sets_link(set_id: str, req: LinkIn) -> dict:
    """Link a tracklist row to the exact catalogue track it is (or undo it).
    Shared with other testers along with the tracklist."""
    try:
        s = shared.sets.set_link(set_id, req.key, req.track)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    _share(set_id)
    return {"set": s}


_matching: set[str] = set()  # sets being matched now
_matching_lock = threading.Lock()


@router.post("/api/sets/{set_id}/auto-link")
def sets_auto_link(set_id: str) -> dict:
    """Match the shown tracklist's rows to catalogue tracks: from the cache all
    testers share first, the rest looked up (exact cuts only) and added to it.
    Rows linked by hand, or already looked up, are left as they are."""
    with _matching_lock:
        busy = set_id in _matching
        _matching.add(set_id)
    if busy:  # already being matched (the window asked twice): as it is now
        s = next((x for x in shared.sets.all() if x["id"] == set_id), None)
        if not s:
            raise HTTPException(status_code=404, detail="no such set")
        return {"set": s}
    try:
        rows = shared.sets.unmatched_rows(set_id)
        found = (
            auto_links(
                rows,
                cached=lookup_matches,
                search=shared.catalogue.search_tracks,
                save=save_matches,
            )
            if rows
            else {}
        )
        s = shared.sets.set_auto_links(set_id, found)
    finally:
        with _matching_lock:
            _matching.discard(set_id)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


@router.post("/api/sets/{set_id}/shared")
def sets_shared(set_id: str) -> dict:
    """Other testers' versions of the set's tracklist, as sources to pick.
    Offline or signed out: the set as it was, with `shared_error`."""
    s = next((x for x in shared.sets.all() if x["id"] == set_id), None)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    if s["platform"] == "1001":  # 1001Tracklists' tracklists aren't shared
        return {"set": s}
    try:
        versions = fetch_shared(s["platform"], s["key"])
    except Exception as exc:
        return {"set": s, "shared_error": str(exc) or "couldn't reach the proxy"}
    return {"set": shared.sets.set_shared(set_id, versions)}


class SourceIn(BaseModel):
    source: Literal[
        "1001",
        "chapters",
        "description",
        "comment",
        "custom",
        "shared",
        "shared-2",
        "shared-3",
        "shared-4",
        "shared-5",
    ]


@router.put("/api/sets/{set_id}/tracklist/source")
def sets_tracklist_source(set_id: str, req: SourceIn) -> dict:
    """Show the set's tracklist from another source it has."""
    try:
        s = shared.sets.select_source(set_id, req.source)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="no tracklist from there yet") from exc
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


class FavoriteIn(BaseModel):
    favorite: bool


@router.put("/api/sets/{set_id}/favorite")
def sets_favorite(set_id: str, req: FavoriteIn) -> dict:
    s = shared.sets.set_favorite(set_id, req.favorite)
    if not s:
        raise HTTPException(status_code=404, detail="no such set")
    return {"set": s}


class PositionIn(BaseModel):
    at: float
    duration: float | None = None  # the set's length, when the player knows it


@router.put("/api/sets/{set_id}/position")
def sets_position(set_id: str, req: PositionIn) -> Response:
    """Remember where the user got to, so the set resumes there."""
    if not shared.sets.set_position(set_id, req.at, duration=req.duration):
        raise HTTPException(status_code=404, detail="no such set")
    return Response(status_code=204)


@router.delete("/api/sets/{set_id}")
def sets_remove(set_id: str) -> Response:
    if not shared.sets.remove(set_id):
        raise HTTPException(status_code=404, detail="no such set")
    return Response(status_code=204)
