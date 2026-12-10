"""On-disk cache of Spotify catalogue answers (search, artists, releases).

Every Spotify request spends the developer account's shared quota, so public
catalogue answers are kept for a while and reused, across restarts. Personal
data (the user's profile and playlists) is never cached: it changes at any
time and isn't ours to keep. Stored in the app's own folder as SQLite.
"""

from __future__ import annotations

import contextlib
import json
import re
import sqlite3
import threading
import time
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_CACHE_PATH = Path(DEFAULT_CONFIG_PATH).parent / "spotify_cache.sqlite"

_ID = r"[A-Za-z0-9]+"
# (path pattern, seconds to keep). Anything else isn't cached.
_TTLS = [
    (re.compile(r"^/search(\?|$)"), 86_400),  # tracklist lookups repeat it a lot
    (re.compile(rf"^/artists/{_ID}/albums(\?|$)"), 6 * 3600),
    (re.compile(rf"^/artists/{_ID}(\?|$)"), 86_400),
    (re.compile(rf"^/albums/{_ID}(/tracks)?(\?|$)"), 86_400),
    (re.compile(rf"^/dj/artist/{_ID}$"), 86_400),  # the proxy's whole-artist-page bundle
]
MAX_ROWS = 5000  # keep the file small: oldest entries go first


def ttl_for(path: str) -> int | None:
    """How long to keep the answer for this API path (after /v1), or None."""
    for pattern, ttl in _TTLS:
        if pattern.match(path):
            return ttl
    return None


class SpotifyCache:
    def __init__(
        self, path: str | Path = DEFAULT_CACHE_PATH, *, clock: Callable[[], float] = time.time
    ):
        self._path = Path(path)
        self._clock = clock
        self._lock = threading.Lock()
        self._db = self._open()

    def _open(self) -> sqlite3.Connection:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(2):
            try:
                db = sqlite3.connect(self._path, check_same_thread=False)
                db.execute(
                    "CREATE TABLE IF NOT EXISTS answers "
                    "(key TEXT PRIMARY KEY, expires REAL, body TEXT)"
                )
                return db
            except sqlite3.DatabaseError:
                if attempt:
                    raise
                self._path.unlink(missing_ok=True)  # corrupt: start over
        raise RuntimeError("unreachable")

    def get(self, key: str) -> dict | None:
        with self._lock, contextlib.suppress(sqlite3.Error, ValueError):
            row = self._db.execute(
                "SELECT body FROM answers WHERE key = ? AND expires > ?", (key, self._clock())
            ).fetchone()
            return json.loads(row[0]) if row else None
        return None

    def put(self, key: str, body: dict, ttl: int) -> None:
        with self._lock, contextlib.suppress(sqlite3.Error):
            now = self._clock()
            self._db.execute(
                "INSERT OR REPLACE INTO answers VALUES (?, ?, ?)",
                (key, now + ttl, json.dumps(body)),
            )
            self._db.execute("DELETE FROM answers WHERE expires <= ?", (now,))
            self._db.execute(
                "DELETE FROM answers WHERE key NOT IN "
                "(SELECT key FROM answers ORDER BY expires DESC LIMIT ?)",
                (MAX_ROWS,),
            )
            self._db.commit()
