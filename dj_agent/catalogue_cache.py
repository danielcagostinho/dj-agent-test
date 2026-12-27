"""On-disk cache of catalogue answers (Deezer search, artists, releases;
YouTube searches), kept a while and reused across restarts, so repeats cost no
requests. Stored in the app's own folder as SQLite.
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
import threading
import time
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_CACHE_PATH = Path(DEFAULT_CONFIG_PATH).parent / "catalogue_cache.sqlite"

MAX_ROWS = 5000  # keep the file small: oldest entries go first


class CatalogueCache:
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
