"""Saved sets: YouTube and SoundCloud mixes, and Apple Music DJ-mix albums
(dj_agent/apple.py), the user keeps to go back to.

A set is a link the user pasted, its title/uploader/artwork from the site's
own oEmbed (public, keyless), the site's embeddable player, and optionally a
tracklist (`dj_agent.tracklist`) with the tracklist page's link. Kept in the
app's own sets.json. Only youtube.com/youtu.be and soundcloud.com links are
accepted, and only those sites' players are embedded.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse
import urllib.request
import uuid
from collections.abc import Callable
from pathlib import Path

from dj_agent.catalogue import PROXY_BASE
from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.shared_tracklists import SHARED_SOURCES, clean_link, row_key
from dj_agent.tracklist import parse_tracklist

DEFAULT_SETS_PATH = Path(DEFAULT_CONFIG_PATH).parent / "sets.json"

_YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
_SC_HOSTS = {"soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"}
_YT_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
_APPLE_HOSTS = {"music.apple.com", "itunes.apple.com", "geo.music.apple.com"}
_APPLE_PATH = re.compile(r"^/([a-z]{2})/album/(?:([^/]+)/)?(\d{1,20})/?$")
_SC_PATH = re.compile(r"^/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)(?:/s-[A-Za-z0-9]+)?/?$")
_IFRAME_SRC = re.compile(r'src="([^"]+)"')
USER_AGENT = "dj-agent-test/0.4 (+https://github.com/danielcagostinho/dj-agent-releases)"


def parse_set_url(url: str) -> dict | None:
    """{platform, key, url} for a YouTube video, SoundCloud track or Apple
    Music album link, else None. `key` identifies the set (the video ID, the
    SoundCloud path, the album's ID)."""
    url = (url or "").strip()
    if not url:
        return None
    if not re.match(r"^https?://", url, re.IGNORECASE):
        if ":" in url.split("/", 1)[0]:
            return None  # another scheme (javascript:, file:, …)
        url = "https://" + url
    p = urllib.parse.urlparse(url)
    host = (p.hostname or "").lower()
    if host in _YT_HOSTS or host == "youtu.be":
        if host == "youtu.be":
            vid = p.path.strip("/").split("/")[0]
        elif p.path in ("/watch", "/watch/"):
            vid = (urllib.parse.parse_qs(p.query).get("v") or [""])[0]
        else:
            m = re.match(r"^/(?:live|embed|shorts|v)/([^/?]+)", p.path)
            vid = m.group(1) if m else ""
        if not _YT_ID.match(vid):
            return None
        return {"platform": "youtube", "key": vid, "url": f"https://www.youtube.com/watch?v={vid}"}
    if host in _SC_HOSTS:
        m = _SC_PATH.match(p.path)
        if not m or m.group(2) in {"sets", "tracks", "likes", "reposts", "albums"}:
            return None
        key = f"{m.group(1)}/{m.group(2)}"
        return {"platform": "soundcloud", "key": key, "url": f"https://soundcloud.com/{key}"}
    if host in _APPLE_HOSTS:
        m = _APPLE_PATH.match(p.path)
        if not m:
            return None
        cc, slug, album = m.groups()
        slug = urllib.parse.quote(urllib.parse.unquote(slug), safe="-") if slug else None
        path = f"{cc}/album/{slug}/{album}" if slug else f"{cc}/album/{album}"
        return {"platform": "apple", "key": album, "url": f"https://music.apple.com/{path}"}
    return None


_TL_HOSTS = {"www.1001tracklists.com", "1001tracklists.com"}
_TL_PATH = re.compile(r"^/tracklist/([a-z0-9]{4,12})(?:/|$)", re.I)


def tracklist_link(url: str) -> dict | None:
    """{platform "1001", key, url} for a 1001Tracklists tracklist page. Such a
    set is only ever made from the site's own export, copied by the user in
    the app's panel: its page is never fetched (the site's terms)."""
    try:
        p = urllib.parse.urlparse((url or "").strip())
    except ValueError:
        return None
    host = (p.hostname or "").lower()
    if p.scheme != "https":
        return None
    if host == "1001.tl":
        # A pasted copy's short link: its own key (it can't be looked up
        # without fetching the page).
        m = re.match(r"^/([a-z0-9]{4,12})/?$", p.path, re.I)
        return (
            {"platform": "1001", "key": f"tl-{m.group(1)}", "url": f"https://1001.tl/{m.group(1)}"}
            if m
            else None
        )
    if host not in _TL_HOSTS:
        return None
    m = _TL_PATH.match(p.path)
    if not m:
        return None
    key = m.group(1).lower()
    return {
        "platform": "1001",
        "key": key,
        "url": f"https://www.1001tracklists.com/tracklist/{key}/",
    }


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        if err.code in (400, 401, 403, 404):
            raise LookupError("that set couldn't be found (or it's private)") from err
        raise


def fetch_details(link: dict, *, http: Callable[[str], dict] = _get_json) -> dict:
    """Title, author, artwork and the embeddable player for a set, from the
    site's oEmbed (an Apple Music album's from its page, with its tracklist:
    dj_agent.apple). Raises LookupError if the site doesn't know it."""
    if link["platform"] == "apple":
        from dj_agent.apple import album_details

        return album_details(link)
    q = urllib.parse.urlencode({"url": link["url"], "format": "json"})
    if link["platform"] == "youtube":
        data = http(f"https://www.youtube.com/oembed?{q}")
        embed = f"https://www.youtube-nocookie.com/embed/{link['key']}?enablejsapi=1"
    else:
        data = http(f"https://soundcloud.com/oembed?{q}")
        m = _IFRAME_SRC.search(data.get("html") or "")
        src = m.group(1).replace("&amp;", "&") if m else ""
        embed = src if src.startswith("https://w.soundcloud.com/player/") else None
    return {
        "title": data.get("title") or link["url"],
        # SoundCloud's oEmbed includes the description (often the tracklist).
        "description": data.get("description") or "",
        "author": data.get("author_name"),
        "image": data.get("thumbnail_url"),
        "embed": embed,
    }


class SignInNeeded(LookupError):
    """The proxy wants the tester signed in (or signed in again)."""


def _proxy_json(url: str) -> dict:
    """GET from the app's proxy (the Cloudflare Worker), which holds the YouTube
    API key. It wants the app's header, a non-default User-Agent and, once
    sign-in is required, the tester's sign-in (dj_agent/account.py)."""
    from dj_agent import account

    req = urllib.request.Request(url, headers=account.current().headers())
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        if err.code == 401:
            account.current().rejected()
            raise SignInNeeded("Sign in to dj-agent-test (Settings → Account) to use this") from err
        if err.code == 404:
            raise LookupError("YouTube doesn't know that video") from err
        raise


class SearchBusy(Exception):
    """YouTube search is limited for now (per person, or the day's allowance)."""

    def __init__(self, retry_after: int):
        super().__init__(f"YouTube search is busy; try again in {retry_after}s")
        self.retry_after = retry_after


def _proxy_search(url: str) -> dict:
    try:
        return _proxy_json(url)
    except urllib.error.HTTPError as err:
        if err.code == 429:
            raise SearchBusy(int(err.headers.get("Retry-After") or 60)) from err
        if err.code == 503:  # the proxy has no YouTube key
            raise LookupError("YouTube search isn't set up") from err
        raise


def search_youtube(query: str, *, http: Callable[[str], dict] = _proxy_search) -> list[dict]:
    """YouTube videos for a search (id, title, channel, image, published), via
    the proxy, which holds the key, caches for a day and limits searches."""
    base = PROXY_BASE
    q = urllib.parse.urlencode({"q": query})
    return http(f"{base}/yt/search?{q}").get("items") or []


MIN_COMMENT_TRACKS = 5  # fewer timestamped tracks than this isn't a tracklist


def _timed_lines(text: str) -> list[str]:
    return [t["line"] for t in parse_tracklist(text) if t["at"] is not None]


# Where a set's tracklist can come from. The page's own: a YouTube video's
# chapters (the description's timestamped lines), its whole description's track
# lines, or the top comment's; a SoundCloud upload's description. Then a
# 1001Tracklists import, and the user's own (typed, pasted, or an edit of any).
# Then other testers' versions, newest first ("shared", "shared-2", …).
PAGE_SOURCES = ("chapters", "description", "comment")
SAVED_SOURCES = ("1001", "custom")
SOURCES = ("1001", *PAGE_SOURCES, "custom", *SHARED_SOURCES)
# What sets saved before sources were kept called theirs.
_OLD_SOURCES = {"youtube": "chapters", "youtube_comment": "comment", "soundcloud": "description"}
_1001_LINK = re.compile(r"^https?://(?:www\.)?(?:1001tracklists\.com|1001\.tl)/", re.I)


def fetch_youtube_sources(
    video_id: str, *, http: Callable[[str], dict] = _proxy_json
) -> dict[str, str]:
    """The tracklists a YouTube set's page offers, as text ready to store:
    "chapters" (the description's timestamped "Artist - Title" lines, which
    YouTube builds chapters from), "description" (every track line in it), and,
    only when there are no chapters, "comment" (the top comment with the most
    timestamped tracks: tracklists are often posted or pinned there). Only
    those found."""
    base = PROXY_BASE
    description = http(f"{base}/yt/video/{video_id}").get("description") or ""
    found = {
        "chapters": "\n".join(_timed_lines(description)),
        "description": tracklist_from_description(description),
    }
    if not found["chapters"]:
        best: list[str] = []
        best_likes = -1
        for c in http(f"{base}/yt/comments/{video_id}").get("items") or []:
            lines = _timed_lines(c.get("text") or "")
            likes = c.get("likes") or 0
            if len(lines) >= MIN_COMMENT_TRACKS and (len(lines), likes) > (len(best), best_likes):
                best, best_likes = lines, likes
        found["comment"] = "\n".join(best)
    return {k: v for k, v in found.items() if v}


def _with_sources(s: dict) -> dict:
    """A stored set with `tracklist_sources` (sets saved before there were
    sources hold just the one tracklist, named for where it came from)."""
    s.pop("tracklist_checked", None)  # replaced by sources_checked
    if "tracklist_sources" in s:
        return s
    source = s.get("tracklist_source")
    text = s.get("tracklist_text")
    if source == "pasted":
        source = "1001" if _1001_LINK.match(s.get("tracklist_url") or "") else "custom"
    source = _OLD_SOURCES.get(source, source)
    s["tracklist_source"] = source if text else None
    s["tracklist_sources"] = {source: text} if text and source else {}
    s["sources_checked"] = False
    return s


class SetsStore:
    def __init__(self, path: str | Path = DEFAULT_SETS_PATH):
        self._path = Path(path)
        self._lock = threading.Lock()
        self._sets, self._crates = self._load()

    def _load(self) -> tuple[list[dict], list[dict]]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            sets = [_with_sources(s) for s in data["sets"] if isinstance(s, dict) and s.get("id")]
        except (OSError, ValueError, KeyError, TypeError):
            return [], []
        crates = data.get("crates") if isinstance(data.get("crates"), list) else []
        crates = [
            {"id": c["id"], "name": c["name"]}
            for c in crates
            if isinstance(c, dict) and c.get("id") and c.get("name")
        ]
        return sets, crates

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"sets": self._sets, "crates": self._crates}), encoding="utf-8")
        tmp.replace(self._path)

    def all(self) -> list[dict]:
        """Favourites first, then newest first. Tracklists are read again from
        their saved text, so improvements to the reader reach saved sets."""
        with self._lock:
            out = []
            for s in self._sets:
                s = dict(s)
                if s.get("tracklist_text"):
                    s["tracklist"] = self._linked(s, parse_tracklist(s["tracklist_text"])) or None
                s["favorite"] = bool(s.get("favorite"))
                s["position"] = int(s.get("position") or 0)
                s["crates"] = list(s.get("crates") or [])
                s["tracklist_sources"] = dict(s.get("tracklist_sources") or {})
                s["sources_checked"] = bool(s.get("sources_checked"))
                s.pop("links", None)
                s.pop("shared_links", None)
                s.pop("auto_links", None)
                out.append(s)
            return sorted(out, key=lambda s: (s["favorite"], s.get("added_at", 0)), reverse=True)

    @staticmethod
    def _links_for(s: dict) -> dict[str, dict]:
        """The links that apply to the shown tracklist: the user's own, over
        those that came with a shared version."""
        shown = (s.get("shared_links") or {}).get(s.get("tracklist_source") or "") or {}
        return {**shown, **(s.get("links") or {})}

    @staticmethod
    def _auto_for(s: dict) -> dict[str, dict]:
        return {k: v for k, v in (s.get("auto_links") or {}).items() if v}

    def _linked(self, s: dict, rows: list[dict]) -> list[dict]:
        """Each row with its `key`; a linked row shows its catalogue track (and
        is no longer an ID), keeping `line` as the tracklist had it."""
        links = self._links_for(s)
        auto = self._auto_for(s)
        out = []
        for row in rows:
            row = {**row, "key": row_key(row)}
            link = links.get(row["key"])
            if not link and not row["id"] and (link := auto.get(row["key"])):
                row["link_auto"] = True
            if link:
                row.update(
                    link=link,
                    artist=link["artist"],
                    title=link["title"],
                    version=link["version"],
                    id=False,
                )
            out.append(row)
        return out

    def set_link(self, set_id: str, key: str, track: dict | None) -> dict | None:
        """Link the row `key` to a catalogue track (None: undo). ValueError if
        it isn't one."""
        link = clean_link(track) if track is not None else None
        if track is not None and not link:
            raise ValueError("not a catalogue track")
        with self._lock:
            s = self._get(set_id)
            if not s:
                return None
            links = s.setdefault("links", {})
            if link:
                links[key[:300]] = link
            else:
                links.pop(key, None)
            self._save()
        return self._fresh(set_id)

    def unmatched_rows(self, set_id: str) -> list[dict]:
        """The shown tracklist's rows not yet matched automatically (nor linked
        by hand), to look up. IDs aren't matched."""
        with self._lock:
            s = self._get(set_id)
            text = (s or {}).get("tracklist_text")
            if not text:
                return []
            done = {**(s.get("auto_links") or {}), **self._links_for(s)}
            return [r for r in parse_tracklist(text) if not r["id"] and row_key(r) not in done]

    def set_auto_links(self, set_id: str, found: dict[str, dict | None]) -> dict | None:
        """Rows matched automatically ({key: link | None}: None looked up, nothing exact)."""
        with self._lock:
            s = self._get(set_id)
            if not s:
                return None
            s.setdefault("auto_links", {}).update(found)
            self._save()
        return self._fresh(set_id)

    def set_shared(self, set_id: str, versions: list[dict]) -> dict | None:
        """Other testers' versions of the set (newest first; the user's own is
        left out), replacing those offered before. The shown one stays the
        user's choice unless it's gone."""
        with self._lock:
            s = self._get(set_id)
            if not s:
                return None
            others = [v for v in versions if not v.get("mine") and v.get("text")]
            sources = {k: v for k, v in s["tracklist_sources"].items() if k not in SHARED_SOURCES}
            shared_links = {}
            for name, v in zip(SHARED_SOURCES, others, strict=False):
                sources[name] = v["text"][:100_000]
                shared_links[name] = v.get("links") or {}
            s["tracklist_sources"] = sources
            s["shared_links"] = shared_links
            current = s.get("tracklist_source")
            if current and current not in sources:
                current = next((k for k in SOURCES if k in sources), None)
            self._show(s, current)
            self._save()
        return self._fresh(set_id)

    def share_payload(self, set_id: str) -> tuple[str, str, str, dict] | None:
        """What this tester shares for the set: (platform, key, the shown
        tracklist's text, the links for its rows). None for a 1001Tracklists
        import (their page, not the tester's) or no set."""
        with self._lock:
            s = self._get(set_id)
            if not s or s.get("tracklist_source") == "1001" or s["platform"] == "1001":
                return None
            text = s.get("tracklist_text") or ""
            keys = {row_key(r) for r in parse_tracklist(text)} if text else set()
            links = {k: v for k, v in self._links_for(s).items() if k in keys}
            return s["platform"], s["key"], text, links

    def set_favorite(self, set_id: str, favorite: bool) -> dict | None:
        with self._lock:
            s = next((x for x in self._sets if x["id"] == set_id), None)
            if not s:
                return None
            s["favorite"] = bool(favorite)
            self._save()
        return next(x for x in self.all() if x["id"] == set_id)

    def add(self, link: dict, details: dict, *, now: float | None = None):
        """Save a set (once per video/track). Returns (the set, whether new)."""
        with self._lock:
            for s in self._sets:
                if (s["platform"], s["key"]) == (link["platform"], link["key"]):
                    return s, False
            s = {
                "id": uuid.uuid4().hex[:12],
                **link,
                "title": details.get("title") or link["url"],
                "author": details.get("author"),
                "image": details.get("image"),
                "embed": details.get("embed"),
                "added_at": time.time() if now is None else now,
                "tracklist": None,
                "tracklist_text": None,
                "tracklist_url": None,
                "tracklist_source": None,
                "tracklist_sources": {},
                "sources_checked": False,
            }
            self._sets.append(s)
            self._save()
            return s, True

    def _get(self, set_id: str) -> dict | None:
        return next((x for x in self._sets if x["id"] == set_id), None)

    def _show(self, s: dict, source: str | None) -> None:
        """Make `source`'s tracklist the one shown (none if None)."""
        text = s["tracklist_sources"].get(source) if source else None
        s["tracklist_source"] = source if text else None
        s["tracklist_text"] = text or None
        s["tracklist"] = (parse_tracklist(text) or None) if text else None

    def _fresh(self, set_id: str) -> dict:
        return next(x for x in self.all() if x["id"] == set_id)

    def set_tracklist(
        self, set_id: str, *, text: str, url: str | None, source: str = "custom"
    ) -> dict | None:
        """Save a tracklist the user typed, pasted or edited ("custom"), or
        imported from 1001Tracklists ("1001"), with its page link, and show it.
        The others found for the set stay, to switch back to."""
        if source not in SAVED_SOURCES:
            raise ValueError(f"not a saved source: {source}")
        with self._lock:
            s = self._get(set_id)
            if not s:
                return None
            text = text[:100_000]
            if text.strip():
                s["tracklist_sources"][source] = text
            else:
                s["tracklist_sources"].pop(source, None)
            s["tracklist_url"] = url or None
            self._show(s, source)
            self._save()
        return self._fresh(set_id)

    def set_sources(self, set_id: str, found: dict[str, str]) -> dict | None:
        """What the set's page offers now (`PAGE_SOURCES`, replacing what it
        offered before). The tracklist shown stays the user's choice; with none
        yet, the first found is shown (chapters, description, comment)."""
        with self._lock:
            s = self._get(set_id)
            if not s:
                return None
            kept = {k: v for k, v in s["tracklist_sources"].items() if k not in PAGE_SOURCES}
            new = {k: found[k] for k in PAGE_SOURCES if found.get(k)}
            s["tracklist_sources"] = {**kept, **new}
            current = s.get("tracklist_source")
            if current not in s["tracklist_sources"]:
                current = next(iter(new), None) or next(iter(kept), None)
            self._show(s, current)
            s["sources_checked"] = True
            self._save()
        return self._fresh(set_id)

    def name_if_unnamed(self, set_id: str, title: str) -> None:
        """Name a set still called by its link (saved before it had a name)."""
        with self._lock:
            s = self._get(set_id)
            if s and title and s.get("title") in (s["url"], None, ""):
                s["title"] = title[:300]
                self._save()

    def mark_checked(self, set_id: str) -> None:
        """Nothing to look for on the set's page (one saved from 1001Tracklists)."""
        with self._lock:
            s = self._get(set_id)
            if s and not s.get("sources_checked"):
                s["sources_checked"] = True
                self._save()

    def select_source(self, set_id: str, source: str) -> dict | None:
        """Show the tracklist from `source`. KeyError if it has none."""
        with self._lock:
            s = self._get(set_id)
            if not s:
                return None
            if not s["tracklist_sources"].get(source):
                raise KeyError(source)
            self._show(s, source)
            self._save()
        return self._fresh(set_id)

    def set_position(
        self,
        set_id: str,
        at: float,
        *,
        duration: float | None = None,
        now: float | None = None,
    ) -> bool:
        """Where the user got to in the set (whole seconds), to resume from;
        when (for "Recently played") and the set's length, when the player knows
        it (for "Continue listening")."""
        with self._lock:
            s = next((x for x in self._sets if x["id"] == set_id), None)
            if not s:
                return False
            s["position"] = max(0, int(at))
            s["played_at"] = time.time() if now is None else now
            if duration and duration > 0:
                s["duration"] = int(duration)
            self._save()
            return True

    # ---- Crates: the user's own collections of sets ----------------------------

    def crates(self) -> list[dict]:
        with self._lock:
            return [dict(c) for c in self._crates]

    def add_crate(self, name: str) -> dict:
        """A new crate, or the one already called that (any case)."""
        name = " ".join(name.split())[:60]
        if not name:
            raise ValueError("a crate needs a name")
        with self._lock:
            same = next((c for c in self._crates if c["name"].lower() == name.lower()), None)
            if same:
                return dict(same)
            crate = {"id": uuid.uuid4().hex[:8], "name": name}
            self._crates.append(crate)
            self._save()
            return dict(crate)

    def rename_crate(self, crate_id: str, name: str) -> dict | None:
        name = " ".join(name.split())[:60]
        if not name:
            raise ValueError("a crate needs a name")
        with self._lock:
            crate = next((c for c in self._crates if c["id"] == crate_id), None)
            if not crate:
                return None
            crate["name"] = name
            self._save()
            return dict(crate)

    def remove_crate(self, crate_id: str) -> bool:
        """Delete a crate; its sets stay saved, just no longer in it."""
        with self._lock:
            kept = [c for c in self._crates if c["id"] != crate_id]
            if len(kept) == len(self._crates):
                return False
            self._crates = kept
            for s in self._sets:
                if crate_id in (s.get("crates") or []):
                    s["crates"] = [c for c in s["crates"] if c != crate_id]
            self._save()
            return True

    def set_crates(self, set_id: str, crate_ids: list[str]) -> dict | None:
        """Which crates a set is in (unknown ids are dropped)."""
        with self._lock:
            s = next((x for x in self._sets if x["id"] == set_id), None)
            if not s:
                return None
            known = {c["id"] for c in self._crates}
            s["crates"] = list(dict.fromkeys(c for c in crate_ids if c in known))
            self._save()
        return next(x for x in self.all() if x["id"] == set_id)

    def remove(self, set_id: str) -> bool:
        with self._lock:
            kept = [s for s in self._sets if s["id"] != set_id]
            if len(kept) == len(self._sets):
                return False
            self._sets = kept
            self._save()
            return True


def tracklist_from_description(description: str) -> str:
    """The track lines of a set's description (e.g. a SoundCloud upload's
    "Tracklist:" section), as text to store as its tracklist. "" if fewer than
    three tracks: a stray "x - y" line isn't a tracklist."""
    tracks = parse_tracklist(description or "")
    if len(tracks) < 3:
        return ""
    return "\n".join(dict.fromkeys(t["line"] for t in tracks))
