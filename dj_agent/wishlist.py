"""The wishlist: tracks the user wants and doesn't have yet.

Added from Spotify (for now, from playlist tracks). Kept in the app's own
wishlist.json, newest first. A wish is a specific cut: the same artist, title
and version is one wish even if Spotify has it under several IDs (single,
album, compilation); a different version is a different wish.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH
from dj_agent.match import _version, normalize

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
