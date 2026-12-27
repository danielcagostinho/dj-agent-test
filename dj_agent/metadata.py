"""Metadata for library tracks, found in the catalogue (Deezer) and confirmed by the user.

For each file, search the catalogue for the same cut (artist, title, version). If that
cut isn't there and the file is a remix or edit, fall back to the original
release and say so; never pass another cut off as the one the user has. Results
wait in a review queue until the user accepts or rejects them.

Kept in the app's own data (`metadata.json`), keyed by the file's path relative
to the library folder. Files are never touched. A full scan is resumable,
paced for the catalogue's rate limit, and never overwrites a confirmed match.
"""

from __future__ import annotations

import contextlib
import json
import threading
import time
from collections.abc import Callable
from pathlib import Path

from dj_agent.catalogue import RateLimited
from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.match import _contains, _version, normalize

DEFAULT_METADATA_PATH = Path(DEFAULT_CONFIG_PATH).parent / "metadata.json"
KEEP_CANDIDATES = 5
# Fields the user can set by hand; shown in preference to the catalogue's.
EDITABLE = ("album", "release_date", "label", "genre")
PAUSE_BETWEEN_TRACKS = 0.5  # seconds: be gentle with the catalogue
MAX_RATE_LIMIT_RETRIES = 3


def _artist_ok(lib_artist: str, candidate: dict) -> bool:
    lib = normalize(lib_artist)
    names = [normalize(a) for a in candidate.get("artists") or [candidate.get("artist")]]
    return any(_contains(lib, n) or _contains(n, lib) for n in names if n)


def best_match(row: dict, candidates: list[dict]) -> tuple[dict | None, str | None]:
    """The candidate for this library file, and whether it's the "exact" cut or
    only the "original" release of a remix/edit. (None, None) if neither."""
    title, version = normalize(row.get("title")), _version(row.get("version"))
    same_song = [
        c
        for c in candidates
        if normalize(c.get("title")) == title and _artist_ok(row.get("artist", ""), c)
    ]
    for c in same_song:
        if _version(c.get("version")) == version:
            return c, "exact"
    if version:  # a remix/edit we couldn't find: offer the original instead
        for c in same_song:
            if _version(c.get("version")) == "":
                return c, "original"
    return None, None


class MetadataStore:
    def __init__(self, path: str | Path = DEFAULT_METADATA_PATH):
        self._path = Path(path)
        self._lock = threading.Lock()
        self._tracks = self._load()

    def _load(self) -> dict:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            return data["tracks"] if isinstance(data.get("tracks"), dict) else {}
        except (OSError, ValueError, AttributeError):
            return {}

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"tracks": self._tracks}), encoding="utf-8")
        tmp.replace(self._path)

    def all(self) -> dict:
        with self._lock:
            return dict(self._tracks)

    def get(self, key: str) -> dict | None:
        with self._lock:
            return self._tracks.get(key)

    def put(self, key: str, entry: dict) -> None:
        with self._lock:
            self._tracks[key] = entry
            self._save()

    def confirm(self, key: str, uri: str | None = None, *, track: dict | None = None) -> dict:
        """Accept the suggestion, or the candidate with `uri`, or a track the user
        found themselves (`track`)."""
        with self._lock:
            entry = dict(self._tracks.get(key) or {})
            chosen = track
            if chosen is None and uri:
                chosen = next(
                    (c for c in entry.get("candidates") or [] if c.get("uri") == uri), None
                )
            if chosen is None:
                chosen = entry.get("spotify")
            if chosen is None:
                raise KeyError(f"nothing to confirm for {key}")
            entry.update(status="confirmed", spotify=chosen)
            self._tracks[key] = entry
            self._save()
            return entry

    def edit(self, key: str, fields: dict) -> dict:
        """Set the user's own values for a track's details. A blank value clears
        that field (falls back to the catalogue's). Unknown fields are ignored."""
        with self._lock:
            entry = dict(self._tracks.get(key) or {})
            edits = dict(entry.get("edits") or {})
            for name in EDITABLE:
                if name in fields:
                    value = str(fields[name] or "").strip()[:200]
                    if value:
                        edits[name] = value
                    else:
                        edits.pop(name, None)
            entry["edits"] = edits
            self._tracks[key] = entry
            self._save()
            return entry

    def confirm_exact(self) -> int:
        """Accept every suggestion that is the same cut; leave "original version
        only" fallbacks for the user. Returns how many were accepted."""
        with self._lock:
            n = 0
            for key, entry in self._tracks.items():
                if entry.get("status") == "suggested" and entry.get("match") == "exact":
                    self._tracks[key] = {**entry, "status": "confirmed"}
                    n += 1
            if n:
                self._save()
            return n

    def reject(self, key: str) -> dict:
        with self._lock:
            entry = dict(self._tracks.get(key) or {})
            entry.update(status="rejected", spotify=None, match=None)
            self._tracks[key] = entry
            self._save()
            return entry


def _search(search: Callable[[str], list[dict]], query: str, sleep) -> list[dict]:
    for attempt in range(MAX_RATE_LIMIT_RETRIES + 1):
        try:
            return search(query)
        except RateLimited as err:
            if attempt == MAX_RATE_LIMIT_RETRIES:
                raise
            sleep(err.retry_after)
    return []


def lookup(row: dict, search: Callable[[str], list[dict]], *, sleep=time.sleep) -> dict:
    """Look one library file up in the catalogue. Returns its review entry (without
    the timestamp)."""
    artist, title, version = row.get("artist", ""), row.get("title", ""), row.get("version", "")
    seen: dict[str, dict] = {}

    def gather(query: str) -> None:
        for t in _search(search, query.strip(), sleep):
            seen.setdefault(t.get("uri"), t)

    gather(f"{artist} {title} {version}")
    match, kind = best_match(row, list(seen.values()))
    if kind != "exact" and _version(version):
        gather(f"{artist} {title}")  # the exact cut wasn't there: look for the original
        match, kind = best_match(row, list(seen.values()))

    candidates = list(seen.values())[:KEEP_CANDIDATES]
    if match is not None and match not in candidates:
        candidates = [match, *candidates[: KEEP_CANDIDATES - 1]]
    return {
        "artist": artist,
        "title": title,
        "version": version,
        "status": "suggested" if match else "not_found",
        "match": kind,
        "spotify": match,
        "candidates": candidates,
    }


def scan(
    rows: list[dict],
    search: Callable[[str], list[dict]],
    store: MetadataStore,
    *,
    mode: str = "missing",
    album_label: Callable[[str], str | None] | None = None,
    genres: Callable[[str], list[str]] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    now: Callable[[], float] = time.time,
    should_stop: Callable[[], bool] = lambda: False,
    on_progress: Callable[[dict], None] = lambda p: None,
) -> None:
    """Look up every library file not yet looked at (`mode="missing"`) or every
    file not confirmed (`mode="all"`) in the catalogue, then fill in genres (by ISRC)
    for any match that doesn't have them yet, including earlier matches. Saves
    after each file, so a stopped or crashed scan resumes where it left off."""

    def needs_search(row: dict) -> bool:
        entry = store.get(row["path"])
        if entry is None:
            return True
        return mode == "all" and entry.get("status") != "confirmed"

    def needs_genres(entry: dict) -> bool:
        isrc = (entry.get("spotify") or {}).get("isrc")
        return bool(genres and isrc and (entry.get("genres") or {}).get("isrc") != isrc)

    labels: dict[str, str | None] = {}  # album id -> label, once per album

    def with_label(track: dict | None) -> dict | None:
        if not track or album_label is None or not track.get("album_id"):
            return track
        aid = track["album_id"]
        if aid not in labels:
            try:
                labels[aid] = album_label(aid)
            except Exception:  # label is a nice-to-have; never fail the track
                return track
        return {**track, "label": labels[aid]}

    pending = [r for r in rows if needs_search(r) or needs_genres(store.get(r["path"]) or {})]
    for i, row in enumerate(pending):
        if should_stop():
            return
        searched = needs_search(row)
        if searched:
            entry = lookup(row, search, sleep=sleep)
            entry["spotify"] = with_label(entry["spotify"])
            previous = store.get(row["path"]) or {}
            if previous.get("edits"):
                entry["edits"] = previous["edits"]  # the user's values outlive rescans
            entry["checked_at"] = now()
        else:
            entry = dict(store.get(row["path"]) or {})

        found_genres = False
        if needs_genres(entry):
            isrc = entry["spotify"]["isrc"]
            try:
                names = genres(isrc)  # type: ignore[misc]
                entry["genres"] = {"isrc": isrc, "names": names}
                found_genres = bool(names)
            except Exception:  # MusicBrainz busy or down: try again next scan
                pass

        store.put(row["path"], entry)
        on_progress(
            {
                "done": i + 1,
                "total": len(pending),
                "status": entry["status"] if searched else None,
                "genres": found_genres,
            }
        )
        if searched and i + 1 < len(pending):
            with contextlib.suppress(Exception):
                sleep(PAUSE_BETWEEN_TRACKS)


class MetadataScanner:
    """Runs one `scan` at a time on a background thread, with progress to poll."""

    def __init__(self, *, pause: float = PAUSE_BETWEEN_TRACKS):
        self.pause = pause
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self.state: dict = {"running": False, "done": 0, "total": 0, "mode": None, "error": None}

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def start(
        self, rows, search, store, *, mode: str = "missing", album_label=None, genres=None
    ) -> bool:
        """Start a scan; False if one is already running."""
        if self.running:
            return False
        self._stop.clear()
        self.state = {
            "running": True,
            "done": 0,
            "total": 0,
            "mode": mode,
            "error": None,
            "results": {"suggested": 0, "not_found": 0, "genres": 0},
        }

        def progress(p: dict) -> None:
            self.state.update(done=p["done"], total=p["total"])
            results = self.state["results"]
            if p.get("status"):
                results[p["status"]] = results.get(p["status"], 0) + 1
            if p.get("genres"):
                results["genres"] += 1

        def sleep(seconds: float) -> None:
            # Waits (pacing, rate limits) end early if the scan is stopped.
            self._stop.wait(seconds if seconds != PAUSE_BETWEEN_TRACKS else self.pause)

        def run() -> None:
            try:
                scan(
                    rows,
                    search,
                    store,
                    mode=mode,
                    album_label=album_label,
                    genres=genres,
                    sleep=sleep,
                    should_stop=self._stop.is_set,
                    on_progress=progress,
                )
            except Exception as err:  # surfaced in the UI; the scan resumes next time
                self.state["error"] = str(err)
            finally:
                self.state["running"] = False

        self._thread = threading.Thread(target=run, name="metadata-scan", daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        self._stop.set()

    def join(self, timeout: float | None = 10) -> None:
        if self._thread:
            self._thread.join(timeout)
