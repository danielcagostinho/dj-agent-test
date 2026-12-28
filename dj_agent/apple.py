"""Apple Music DJ-mix albums as sets (e.g. "Club Mix 012: Odd Mob (DJ Mix)").

The album's public page lists its tracks in order, as schema.org JSON (names
and lengths, no artists); Apple's public lookup (the iTunes Search API, no key)
gives each song's artists and exact length. The set's tracklist is those
tracks, each timed by adding up the lengths before it, as the "chapters"
source. Apple's lookup alone doesn't list a DJ mix's tracks, hence the page.

Only when the user adds or previews an album, or looks on its page again: one
page and one lookup. Apple's player can't be driven from the app (no seek or
play API without a developer token), so these sets have no embed; the set's
page links to Apple Music instead.
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from collections.abc import Callable

_LD = re.compile(
    r'<script[^>]*id="?schema:music-album"?[^>]*type="application/ld\+json"[^>]*>(.*?)</script>',
    re.S,
)
_DURATION = re.compile(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$")
_SONG_ID = re.compile(r"/song/(?:[^/]+/)?(\d{1,20})(?:[/?#]|$)")
_MIXED = re.compile(r"\s*[\[(]Mixed[\])]\s*$", re.I)
_FEAT = re.compile(r"\s*[\[(](?:feat\.?|ft\.?|featuring)\s[^\])]*[\])]", re.I)
_LOOKUP = "https://itunes.apple.com/lookup"
_IMAGE = re.compile(r"^https://[a-z0-9-]+\.mzstatic\.com/")
USER_AGENT = "dj-agent-test (+https://github.com/danielcagostinho/dj-agent-releases)"
MAX_TRACKS = 200


def _get_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.read(5_000_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as err:
        if err.code in (400, 403, 404, 410):
            raise LookupError("Apple Music doesn't know that album") from err
        raise


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read() or b"{}")


def clean_title(name: str) -> str:
    """A mix's track name as a tracklist line's title: without the mix's
    "(Mixed)" and the feat. credit (the artists already have it)."""
    name = _MIXED.sub("", name or "")
    return _FEAT.sub("", name).strip()


def _seconds(duration: str | None) -> float:
    m = _DURATION.match(duration or "")
    if not m:
        return 0.0
    h, mins, s = m.groups()
    return int(h or 0) * 3600 + int(mins or 0) * 60 + float(s or 0)


def _clock(seconds: float) -> str:
    s = int(seconds)
    h, rest = divmod(s, 3600)
    m, s = divmod(rest, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def _album_json(page: str) -> dict:
    m = _LD.search(page)
    if not m:
        raise LookupError("that Apple Music page isn't an album")
    try:
        data = json.loads(m.group(1))
    except ValueError as err:
        raise LookupError("that Apple Music page isn't an album") from err
    if not isinstance(data, dict) or not isinstance(data.get("tracks"), list):
        raise LookupError("that Apple Music page isn't an album")
    return data


def _artists(by) -> str:
    items = by if isinstance(by, list) else [by]
    names = [str(a.get("name")) for a in items if isinstance(a, dict) and a.get("name")]
    return ", ".join(names)


def album_details(
    link: dict,
    *,
    http_text: Callable[[str], str] = _get_text,
    http_json: Callable[[str], dict] = _get_json,
) -> dict:
    """Title, artist, artwork and the timed tracklist of an Apple Music album
    (`link` from sets.parse_set_url). LookupError if it isn't one."""
    data = _album_json(http_text(link["url"]))
    tracks = []
    for t in data["tracks"][:MAX_TRACKS]:
        if not isinstance(t, dict):
            continue
        m = _SONG_ID.search(str(t.get("url") or ""))
        tracks.append(
            {
                "id": m.group(1) if m else None,
                "name": str(t.get("name") or ""),
                "seconds": _seconds(t.get("duration")),
            }
        )

    # Each song's artists and exact length. Best effort: without it, the
    # page's names and lengths (the tracks stay unnamed IDs).
    songs: dict[str, dict] = {}
    ids = [t["id"] for t in tracks if t["id"]]
    country = link["url"].split("/")[3] if link["url"].count("/") >= 3 else "us"
    try:
        for i in range(0, len(ids), 100):
            q = urllib.parse.urlencode({"id": ",".join(ids[i : i + 100]), "country": country})
            for r in http_json(f"{_LOOKUP}?{q}").get("results") or []:
                if isinstance(r, dict) and r.get("wrapperType") == "track":
                    songs[str(r.get("trackId"))] = r
    except (OSError, ValueError):
        songs = {}

    lines, at = [], 0.0
    for t in tracks:
        song = songs.get(t["id"] or "", {})
        artist = str(song.get("artistName") or "").strip() or "ID"
        title = clean_title(str(song.get("trackName") or t["name"]))
        if artist == "ID" and re.match(r"^ID\b", title):
            title = "ID"  # "ID (from Club Mix 012: Odd Mob)"
        if title:
            lines.append(f"{_clock(at)} {artist} - {title}")
        ms = song.get("trackTimeMillis")
        at += ms / 1000 if isinstance(ms, (int, float)) and ms > 0 else t["seconds"]

    image = str(data.get("image") or "")
    return {
        "title": str(data.get("name") or link["url"]),
        "author": _artists(data.get("byArtist")) or None,
        "image": image if _IMAGE.match(image) else None,
        "embed": None,
        "description": "",
        "tracklist": "\n".join(lines),
    }
