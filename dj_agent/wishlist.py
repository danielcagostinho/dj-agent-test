"""The wishlist: tracks the user wants and doesn't have yet.

Added from Spotify (for now, from playlist tracks). Kept in the app's own
wishlist.json, newest first. A wish is a specific cut: the same artist, title
and version is one wish even if Spotify has it under several IDs (single,
album, compilation); a different version is a different wish.

Arrivals: `check` looks for each wish in the staging and library folders (by
filename, strict versions, as `dj_agent.match`). A match becomes the wish's
`arrival`, for the user to review: `confirm` marks the wish got (`got_at`),
`reject` stops that file matching it again.

IDs: unidentified tracks from a pasted tracklist (`kind: "id"`) are kept with
the tracklist's link and their place in the set, so the user can go back and
see if they've been identified. They have no Spotify track and never match.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.match import LibraryIndex, _version, normalize

DEFAULT_WISHLIST_PATH = Path(DEFAULT_CONFIG_PATH).parent / "wishlist.json"

# What a wish keeps from a Spotify track ("owned" is a library fact, not stored).
_FIELDS = ("uri", "id", "artist", "artists", "title", "version", "album", "image", "url")


def _identity(item: dict) -> tuple[str, str, str]:
    artists = item.get("artists") or [item.get("artist") or ""]
    return (normalize(artists[0]), normalize(item.get("title")), _version(item.get("version")))


def _is_id(item: dict) -> bool:
    return item.get("kind") == "id"


def _id_uri(source: dict, line: dict) -> str:
    """A stable key for an ID: its tracklist and place in the set."""
    key = f"{source.get('tracklist_url')}|{line.get('n')}|{line.get('line')}"
    return "id:" + hashlib.sha1(key.encode(), usedforsecurity=False).hexdigest()[:16]


class WishlistStore:
    def __init__(self, path: str | Path = DEFAULT_WISHLIST_PATH):
        self._path = Path(path)
        self._lock = threading.Lock()
        self._items = self._load()

    def _load(self) -> list[dict]:
        try:
            items = json.loads(self._path.read_text(encoding="utf-8"))["items"]
            return [i for i in items if isinstance(i, dict) and i.get("uri")]
        except (OSError, ValueError, KeyError, TypeError):
            return []

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"items": self._items}), encoding="utf-8")
        tmp.replace(self._path)

    def all(self) -> list[dict]:
        with self._lock:
            return sorted(self._items, key=lambda i: i.get("added_at", 0), reverse=True)

    def add(self, track: dict, *, source: dict | None = None, now: float | None = None):
        """Add a Spotify track. Returns (the wish, whether it was new)."""
        with self._lock:
            ident = _identity(track)
            for item in self._items:
                if item["uri"] == track.get("uri") or (
                    not _is_id(item) and _identity(item) == ident
                ):
                    return item, False
            item = {k: track.get(k) for k in _FIELDS}
            item["added_at"] = time.time() if now is None else now
            item["source"] = source or {}
            self._items.append(item)
            self._save()
            return item, True

    def wished(self, track: dict) -> bool:
        """Is this track (same ID or same cut) already on the wishlist?"""
        ident = _identity(track)
        with self._lock:
            return any(
                i["uri"] == track.get("uri") or (not _is_id(i) and _identity(i) == ident)
                for i in self._items
            )

    def add_many(
        self, tracks: list[dict], *, source: dict | None = None, now: float | None = None
    ) -> int:
        """Add several Spotify tracks (e.g. picks from a pasted tracklist) in one
        save. Returns how many were new."""
        stamp = time.time() if now is None else now
        with self._lock:
            known = {i["uri"] for i in self._items} | {
                _identity(i) for i in self._items if not _is_id(i)
            }
            added = 0
            for n, track in enumerate(tracks):
                if track.get("uri") in known or _identity(track) in known:
                    continue
                item = {k: track.get(k) for k in _FIELDS}
                # Newest first, but the tracklist's own order within the batch.
                item["added_at"] = stamp - n * 1e-3
                item["source"] = source or {}
                self._items.append(item)
                known |= {item["uri"], _identity(item)}
                added += 1
            if added:
                self._save()
            return added

    def add_ids(self, lines: list[dict], *, source: dict, now: float | None = None) -> int:
        """Keep unidentified tracks from a tracklist (`source` has its name and
        link). `lines` are parsed tracklist lines. Returns how many were new."""
        stamp = time.time() if now is None else now
        with self._lock:
            known = {i["uri"] for i in self._items}
            added = 0
            for n, line in enumerate(lines):
                uri = _id_uri(source, line)
                if uri in known:
                    continue
                self._items.append(
                    {
                        "kind": "id",
                        "uri": uri,
                        "artist": line.get("artist") or "ID",
                        "artists": [line.get("artist") or "ID"],
                        "title": line.get("title") or "ID",
                        "version": line.get("version") or "",
                        "line": line.get("line"),
                        "position": line.get("n"),
                        "added_at": stamp - n * 1e-3,
                        "source": source,
                    }
                )
                known.add(uri)
                added += 1
            if added:
                self._save()
            return added

    def remove(self, uri: str) -> bool:
        with self._lock:
            kept = [i for i in self._items if i["uri"] != uri]
            if len(kept) == len(self._items):
                return False
            self._items = kept
            self._save()
            return True

    # --- arrivals -----------------------------------------------------------

    def check(self, files: list[dict], *, now: float | None = None) -> list[dict]:
        """Match wishes against the files now in staging and the library.
        `files` have folder ("staging"/"library"), artist, title, version, path
        and name. Returns the wishes that have just arrived (each announced once;
        a file moving from staging to the library is followed, not re-announced)."""
        index = LibraryIndex(files)
        stamp = time.time() if now is None else now
        arrived, changed = [], False
        with self._lock:
            for item in self._items:
                if item.get("got_at") or _is_id(item):
                    continue  # settled, or an ID: nothing to match yet
                rejected = set(item.get("rejected") or [])
                found = [f for f in index.find(item) if f["path"] not in rejected]
                # Prefer the library copy: that's where the track ends up.
                found.sort(key=lambda f: (f["folder"] != "library", f["path"]))
                old = item.get("arrival")
                if not found:
                    if old:
                        del item["arrival"]
                        changed = True
                    continue
                best = found[0]
                new = {
                    "folder": best["folder"],
                    "path": best["path"],
                    "name": best["name"],
                    "found_at": old["found_at"] if old else stamp,
                }
                if new != old:
                    item["arrival"] = new
                    changed = True
                    if not old:
                        arrived.append(item)
            if changed:
                self._save()
            return [dict(i) for i in arrived]

    def confirm(self, uri: str, *, now: float | None = None) -> dict | None:
        """The arrived file is the right track: the wish is got."""
        with self._lock:
            item = self._find(uri)
            if not item or not item.get("arrival"):
                return None
            item["got_at"] = time.time() if now is None else now
            self._save()
            return dict(item)

    def reject(self, uri: str) -> dict | None:
        """The arrived file isn't the right track: never match it to this wish."""
        with self._lock:
            item = self._find(uri)
            if not item or not item.get("arrival") or item.get("got_at"):
                return None
            item.setdefault("rejected", []).append(item.pop("arrival")["path"])
            self._save()
            return dict(item)

    def _find(self, uri: str) -> dict | None:
        return next((i for i in self._items if i["uri"] == uri), None)
