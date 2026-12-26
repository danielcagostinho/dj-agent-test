"""Checking the wishlist on Soulseek, in the background (feature flag
"soulseek", while the app's slskd is signed in).

Only the wishes the user marks to watch. Gently, so the app never floods the
network: one search every few minutes,
each wish at most once a day, oldest-checked first; finished searches are
removed from slskd. A wish counts as found when a peer has the same cut (an
extended version of it is fine) by the same artist (in the file name or its
folders), lossless or MP3 at 320 kbps or more. A find keeps its first date
(`found_at`), which the window announces once; a later quiet day (peers come
and go) only updates `count`.
"""

from __future__ import annotations

import contextlib
import json
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path, PurePosixPath, PureWindowsPath

from dj_agent.library import _parse_filename
from dj_agent.match import _version, normalize, same_artists, shorter_cut

LOSSLESS = {".flac", ".wav", ".aiff", ".aif"}
_AUDIO = LOSSLESS | {".mp3", ".m4a", ".aac", ".ogg", ".opus", ".alac", ".wma"}
KEEP_SEEN = 20  # earlier matches remembered per wish
SEARCH_EVERY = 180.0  # seconds between searches
RECHECK_AFTER = 86_400.0  # each wish at most once a day


def _parts(remote: str) -> list[str]:
    return list((PureWindowsPath if "\\" in remote else PurePosixPath)(remote).parts)


def _format(name: str, bitrate: int | None) -> str | None:
    ext = PurePosixPath(name).suffix.lower()
    if ext in LOSSLESS:
        return ext.lstrip(".").upper()
    if ext == ".mp3" and bitrate is not None and bitrate >= 320:
        return "MP3 320"
    return None


def _bare_stem(name: str) -> str:
    """A file's name without extension or a leading track number ("03 Glue",
    "01. Artist - Title")."""
    stem = PurePosixPath(name).stem
    return re.sub(r"^\d{1,3}[\s._-]+", "", stem) if re.match(r"^\d{1,3}[\s._-]", stem) else stem


def _same_track(want: dict, parts: list[str], aliases: list[dict] | None = None) -> bool:
    if aliases and any(_same_track(a, parts) for a in aliases):
        return True  # a name the user picked for this wish before
    stem = _bare_stem(parts[-1])
    got = _parse_filename(stem)
    if normalize(got.title or stem) != normalize(want["title"]):
        return False
    have, wanted = _version(got.version), _version(want.get("version"))
    if have != wanted and shorter_cut(have) != wanted:
        return False
    if got.artist and same_artists(got.artist, want["artist"]):
        return True
    return same_artists(" ".join(parts[:-1]), want["artist"])


def matching_files(
    want: dict, responses: list[dict], aliases: list[dict] | None = None
) -> list[dict]:
    """The files in slskd search responses that are the wished-for track."""
    out = []
    for user in responses or []:
        for f in user.get("files") or []:
            parts = _parts(f.get("filename", ""))
            if not parts:
                continue
            fmt = _format(parts[-1], f.get("bitRate"))
            if fmt and _same_track(want, parts, aliases):
                out.append({"username": user.get("username", ""), "name": parts[-1], "format": fmt})
    return out


class FoundStore:
    """Per wish: when it was last checked, and when it was first found."""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        try:
            self._data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self._data = {}

    def get(self, uri: str) -> dict | None:
        return self._data.get(uri)

    def all(self) -> dict:
        return dict(self._data)

    def rename(self, old: str, new: str) -> None:
        """A wish's uri changed (found in the catalogue): its state follows."""
        with self._lock:
            if old not in self._data:
                return
            entry = self._data.pop(old)
            self._data[new] = {**entry, **(self._data.get(new) or {})}
            self._save()

    def watched(self, uri: str) -> bool:
        return bool((self._data.get(uri) or {}).get("watched"))

    def watch(self, uri: str, on: bool) -> dict:
        """Mark a wish to be checked on Soulseek (or not)."""
        with self._lock:
            entry = {**(self._data.get(uri) or {}), "watched": bool(on)}
            self._data[uri] = entry
            self._save()
            return entry

    def downloading(
        self, uri: str, username: str, filename: str, now: float, *, picked_other: bool = False
    ) -> dict:
        """Remember a download the user started for this wish. `picked_other`:
        it wasn't recognised as the track, but the user chose it, so its name
        is learnt as another name for the wish (`aliases`)."""
        name = _parts(filename)[-1] if filename else filename
        with self._lock:
            entry = {
                **(self._data.get(uri) or {}),
                "download": {"username": username, "filename": filename, "name": name, "at": now},
            }
            if picked_other and name:
                got = _parse_filename(_bare_stem(name))
                alias = {"artist": got.artist, "title": got.title, "version": got.version or ""}
                known = entry.get("aliases") or []
                if got.title and alias not in known:
                    entry["aliases"] = [*known, alias]
            self._data[uri] = entry
            self._save()
            return entry

    def remember_results(self, uri: str, results: list[dict], now: float) -> None:
        """Keep this search's matches, so a file seen before (its peer offline
        or slow next time) can still be offered."""
        new = [{**r, "seen_at": now} for r in results if r.get("match")]
        if not new:
            return
        with self._lock:
            entry = dict(self._data.get(uri) or {})
            keys = {(r["username"], r["filename"]) for r in new}
            old = [r for r in entry.get("seen") or [] if (r["username"], r["filename"]) not in keys]
            entry["seen"] = (new + old)[:KEEP_SEEN]
            self._data[uri] = entry
            self._save()

    def with_earlier(self, uri: str, results: list[dict]) -> list[dict]:
        """This search's results plus matches seen earlier that it didn't
        bring back (marked `earlier`: when), after its own matches."""
        here = {(r["username"], r["filename"]) for r in results}
        earlier = [
            {**{k: v for k, v in r.items() if k != "seen_at"}, "earlier": r.get("seen_at")}
            for r in (self._data.get(uri) or {}).get("seen") or []
            if (r["username"], r["filename"]) not in here
        ]
        matches = [r for r in results if r.get("match")]
        others = [r for r in results if not r.get("match")]
        return matches + earlier + others

    def aliases(self, uri: str) -> list[dict]:
        """Other names the user has shown this wish goes by."""
        return list((self._data.get(uri) or {}).get("aliases") or [])

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self._data), encoding="utf-8")

    def record(self, uri: str, files: list[dict], now: float) -> dict:
        with self._lock:
            entry = dict(self._data.get(uri) or {})
            entry["checked_at"] = now
            entry["count"] = len(files)
            if files:
                entry.setdefault("found_at", now)
                lossless = [f for f in files if f["format"] != "MP3 320"]
                entry["best"] = (lossless or files)[0]["format"]
            self._data[uri] = entry
            self._save()
            return entry


class SoulseekWatcher:
    def __init__(
        self,
        store: FoundStore,
        *,
        wishes: Callable[[], list[dict]],
        client: Callable[[], object | None],
        now: Callable[[], float] = time.time,
        blocked: Callable[[], set[str]] = set,
    ):
        self.store = store
        self._wishes = wishes
        self._client = client
        self._now = now
        self._blocked = blocked

    def _next(self) -> dict | None:
        now = self._now()
        due = []
        for w in self._wishes():
            if (
                not self.store.watched(w["uri"])
                or w.get("got_at")
                or w.get("kind") == "id"
                or not w.get("title")
                or not w.get("artist")
            ):
                continue
            checked = (self.store.get(w["uri"]) or {}).get("checked_at")
            if checked is None or now - checked >= RECHECK_AFTER:
                due.append((checked or 0.0, w))
        return min(due, key=lambda d: d[0])[1] if due else None

    def tick(self) -> str | None:
        """Check the next wish that's due; its uri, or None if nothing ran."""
        client = self._client()
        if client is None:
            return None
        wish = self._next()
        if wish is None:
            return None
        want = {k: wish.get(k) or "" for k in ("artist", "title", "version")}
        search_id = client.start_search(want)
        try:
            responses = client.results(search_id)
        finally:
            with contextlib.suppress(Exception):  # else slskd keeps it: harmless
                client.delete_search(search_id)
        from dj_agent.soulseek import drop_blocked

        responses = drop_blocked(responses, self._blocked())
        found = matching_files(want, responses, self.store.aliases(wish["uri"]))
        self.store.record(wish["uri"], found, self._now())
        return wish["uri"]

    def run(self, stop: threading.Event, every: float = SEARCH_EVERY) -> None:
        """Check a wish every `every` seconds until `stop` is set."""
        while not stop.wait(every):
            with contextlib.suppress(Exception):  # slskd offline: next round
                self.tick()


def _format_rank(row: dict, prefer: str) -> int:
    """0 for the preferred format, then other good ones; unusable formats last."""
    ext = row["format"]
    lossless = f".{ext}" in LOSSLESS
    mp3_320 = ext == "mp3" and (row.get("bitrate") or 0) >= 320
    if not (lossless or mp3_320):
        return 3
    if prefer == "mp3":
        return 0 if mp3_320 else 1
    if prefer in ("flac", "wav", "aiff"):
        if ext == prefer or (prefer == "aiff" and ext == "aif"):
            return 0
        return 1 if lossless else 2
    return 0 if lossless else 1


_EXTENDED = re.compile(r"\bextended\b", re.IGNORECASE)


def rank_results(
    rows: list[dict], prefer: str = "lossless", *, extended: bool = False
) -> list[dict]:
    """The wished-for track first (its Extended Mix first, if preferred), in
    the preferred format, then other good formats; within those, peers who can
    send now, then the fastest."""
    return sorted(
        rows,
        key=lambda r: (
            not r["match"],
            extended and not _EXTENDED.search(r["name"]),
            _format_rank(r, prefer),
            not r["free_slot"],
            -(r.get("speed_kbs") or 0),
        ),
    )


def ranked_results(
    want: dict,
    responses: list[dict],
    aliases: list[dict] | None = None,
    *,
    prefer: str = "lossless",
    extended: bool = False,
) -> list[dict]:
    """Every file in the responses, ranked (`rank_results`); `match` marks the
    wished-for track."""
    rows = []
    for user in responses or []:
        free = bool(user.get("hasFreeUploadSlot", True))
        speed = user.get("uploadSpeed") or 0
        for f in user.get("files") or []:
            parts = _parts(f.get("filename", ""))
            if not parts:
                continue
            ext = PurePosixPath(parts[-1]).suffix.lower()
            if ext not in _AUDIO:
                continue  # covers, playlists, .nfo…: not something to download
            fmt = _format(parts[-1], f.get("bitRate"))
            rows.append(
                {
                    "username": user.get("username", ""),
                    "filename": f.get("filename", ""),
                    "name": parts[-1],
                    "folder": parts[-2] if len(parts) > 1 else "",
                    "size": f.get("size", 0),
                    "size_mb": round((f.get("size") or 0) / 1_048_576, 1),
                    "format": ext.lstrip("."),
                    "bitrate": f.get("bitRate"),
                    "free_slot": free,
                    "speed_kbs": round(speed / 1024),
                    "queue": user.get("queueLength") or 0,
                    "match": bool(fmt) and _same_track(want, parts, aliases),
                }
            )
    return rank_results(rows, prefer, extended=extended)


class SearchCache:
    """Recent searches' results by their search words, kept an hour (in
    memory), so reopening a track's search shows them without asking Soulseek
    again. A longer search for the same words adds to what's kept."""

    TTL = 3600

    def __init__(self):
        self._lock = threading.Lock()
        self._data: dict[str, tuple[float, list[dict]]] = {}

    @staticmethod
    def _key(want: dict) -> str:
        from dj_agent.soulseek import search_text

        return search_text(want).lower()

    def put(self, want: dict, results: list[dict], now: float) -> None:
        key = self._key(want)
        with self._lock:
            at, kept = self._data.get(key, (0.0, []))
            if now - at > self.TTL:
                kept = []
            seen = {(r["username"], r["filename"]) for r in results}
            merged = results + [r for r in kept if (r["username"], r["filename"]) not in seen]
            self._data[key] = (now, merged)

    def get(self, want: dict, now: float) -> tuple[list[dict] | None, float | None]:
        with self._lock:
            hit = self._data.get(self._key(want))
        if not hit or now - hit[0] > self.TTL:
            return None, None
        return list(hit[1]), hit[0]
