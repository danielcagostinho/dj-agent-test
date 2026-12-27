"""Tracklists shared between testers, through the proxy (the Cloudflare Worker):
a tester's edits and the rows they linked to a catalogue track go up
automatically; other testers' versions of the same set come back, newest first
and without names, as sources to pick (see SetsStore.set_shared).

A row's link is keyed by `row_key`: the track's names, so it survives a
renumbered or retimed tracklist; an unidentified track's key also has its
moment (or its place), so each ID is linked on its own.
"""

from __future__ import annotations

import contextlib
import json
import re
import urllib.error
import urllib.request
from collections.abc import Callable

from dj_agent.catalogue import PROXY_BASE, CatalogueError, RateLimited
from dj_agent.match import normalize

MAX_MATCHES = 200  # rows per lookup in the shared cache
SHARED_SOURCES = ("shared", "shared-2", "shared-3", "shared-4", "shared-5")
MAX_LINKS = 500
_URI = re.compile(r"^deezer:track:\d{1,20}$")
_URL = re.compile(r"^https://www\.deezer\.com/")
_IMAGE = re.compile(r"^https://[a-z0-9-]+\.dzcdn\.net/")
_FIELDS = ("artist", "title", "version", "name", "album")


def row_key(row: dict) -> str:
    """Which row of a tracklist a link belongs to."""
    base = normalize(f"{row.get('artist')} - {row.get('title')} {row.get('version') or ''}")
    if row.get("id"):
        at = row.get("at")
        base += f"#{int(at) if at is not None else 'n' + str(row.get('n'))}"
    return base[:300]


def clean_link(track: dict | None) -> dict | None:
    """A catalogue track as a row's link: its uri and names, nothing else (None
    if it isn't a Deezer track)."""
    if not isinstance(track, dict) or not _URI.match(str(track.get("uri") or "")):
        return None
    out = {"uri": track["uri"], **{f: str(track.get(f) or "")[:300] for f in _FIELDS}}
    url, image = str(track.get("url") or ""), str(track.get("image") or "")
    out["url"] = url if _URL.match(url) and len(url) <= 500 else None
    out["image"] = image if _IMAGE.match(image) and len(image) <= 500 else None
    return out


def clean_links(links: dict | None) -> dict[str, dict]:
    out = {}
    for k, v in list((links or {}).items())[:MAX_LINKS]:
        link = clean_link(v)
        if link and isinstance(k, str) and len(k) <= 300:
            out[k] = link
    return out


def _path(platform: str, key: str) -> str:
    return f"{PROXY_BASE}/tracklists/{platform}/{key}"


def _request(url: str, *, method: str = "GET", body: dict | None = None) -> dict:
    from dj_agent import account

    headers = account.current().headers()
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers = {**headers, "Content-Type": "application/json"}
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return json.loads(res.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as err:
        if err.code == 401:
            account.current().rejected()
        raise


def fetch_shared(platform: str, key: str, *, http: Callable[..., dict] = _request) -> list[dict]:
    """The versions testers shared for a set: text, links, updated_at, mine."""
    found = http(_path(platform, key)).get("tracklists") or []
    return [
        {
            "text": str(t.get("text") or ""),
            "links": clean_links(t.get("links")),
            "updated_at": t.get("updated_at"),
            "mine": bool(t.get("mine")),
        }
        for t in found
        if isinstance(t, dict)
    ]


def share_tracklist(
    platform: str,
    key: str,
    text: str,
    links: dict,
    *,
    http: Callable[..., dict] = _request,
) -> None:
    """This tester's version of a set (replacing theirs; empty text takes it back)."""
    http(_path(platform, key), method="PUT", body={"text": text, "links": links})


# ---- Automatic links: rows matched to the catalogue, cached for everyone -----


def lookup_matches(keys: list[str], *, http: Callable[..., dict] = _request) -> dict:
    """What the proxy's cache knows for these row keys: {key: link | None}
    (None: looked up recently, nothing exact). Unknown keys are left out."""
    got = http(f"{PROXY_BASE}/matches/lookup", method="POST", body={"keys": keys})
    out = {}
    for k, v in (got.get("matches") or {}).items():
        if v is None:
            out[k] = None
        elif link := clean_link(v):
            out[k] = link
    return out


def save_matches(entries: dict, *, http: Callable[..., dict] = _request) -> None:
    """Rows this app looked up, for everyone ({key: link | None})."""
    http(f"{PROXY_BASE}/matches", method="POST", body={"matches": entries})


def _no_waiting(seconds: float) -> None:
    raise RateLimited(int(seconds))


def auto_links(
    rows: list[dict],
    *,
    cached: Callable[[list[str]], dict],
    search: Callable[[str], list[dict]],
    save: Callable[[dict], None],
) -> dict[str, dict | None]:
    """Match a tracklist's rows to catalogue tracks: {key: link | None}. The
    shared cache first; the rest looked up (only an exact cut counts), and those
    answers saved to the cache for everyone. IDs aren't matched. The catalogue
    busy or unreachable: what was found so far."""
    from dj_agent.metadata import lookup

    wanted = {row_key(r): r for r in rows if not r.get("id") and r.get("artist") and r.get("title")}
    keys = list(wanted)[:MAX_MATCHES]
    if not keys:
        return {}
    found: dict[str, dict | None] = {}
    with contextlib.suppress(Exception):  # offline or signed out: look them up here
        found.update(cached(keys))
    new: dict[str, dict | None] = {}
    for k in keys:
        if k in found:
            continue
        try:
            entry = lookup(wanted[k], search, sleep=_no_waiting)
        except (RateLimited, CatalogueError):
            break
        new[k] = clean_link(entry["spotify"]) if entry["match"] == "exact" else None
    if new:
        with contextlib.suppress(Exception):
            save(new)
    return {**found, **new}
