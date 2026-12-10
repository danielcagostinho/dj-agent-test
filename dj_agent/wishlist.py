"""The wishlist: tracks the user wants and doesn't have yet.

Added from Spotify (for now, from playlist tracks). Kept in the app's own
wishlist.json, newest first. A wish is a specific cut: the same artist, title
and version is one wish even if Spotify has it under several IDs (single,
album, compilation); a different version is a different wish.

Arrivals: `check` looks for each wish in the staging and library folders (by
filename, strict versions, as `dj_agent.match`). A match becomes the wish's
`arrival`, for the user to review: `confirm` marks the wish got (`got_at`),
`reject` stops that file matching it again.
"""

from __future__ import annotations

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
                if item["uri"] == track.get("uri") or _identity(item) == ident:
                    return item, False
            item = {k: track.get(k) for k in _FIELDS}
            item["added_at"] = time.time() if now is None else now
            item["source"] = source or {}
            self._items.append(item)
            self._save()
            return item, True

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
                if item.get("got_at"):
                    continue  # reviewed and confirmed: settled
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
