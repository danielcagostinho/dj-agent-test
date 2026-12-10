"""Deezer cover art, fetched by the sidecar for the window (main.cjs redirects
the window's dzcdn.net image requests here).

Deezer's image server refuses (403) bursts from one address, and a page of
search results is a burst. So covers are fetched two at a time, a refusal is
waited out and retried, and each cover is kept on disk (by its address) so
it's only fetched once.
"""

from __future__ import annotations

import hashlib
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_DIR = Path(DEFAULT_CONFIG_PATH).parent / "covers"
COVER = re.compile(
    r"^https://(cdn-images|e-cdns-images)\.dzcdn\.net/images/(cover|artist)/[0-9a-f]{32}/\d{2,4}x\d{2,4}-[\w-]+\.jpg$"
)
WAITS = (1.5, 3.0, 6.0)  # after each refusal


class Refused(Exception):
    """Deezer's image server said no (its burst limit)."""


def _http(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "dj-agent-test (desktop app)"})
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            return res.read()
    except urllib.error.HTTPError as exc:
        if exc.code in (403, 429):
            raise Refused() from exc
        raise


class CoverCache:
    def __init__(
        self,
        folder: str | Path = DEFAULT_DIR,
        *,
        http: Callable[[str], bytes] = _http,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.folder = Path(folder)
        self._http = http
        self._sleep = sleep
        self._slots = threading.Semaphore(2)

    def _path(self, url: str) -> Path:
        return self.folder / f"{hashlib.sha256(url.encode()).hexdigest()}.jpg"

    def has(self, url: str) -> bool:
        return self._path(url).is_file()

    def get(self, url: str) -> bytes:
        """The cover's bytes (from disk, else Deezer). ValueError for anything
        that isn't a Deezer cover address; Refused if it keeps refusing."""
        if not COVER.match(url):
            raise ValueError("not a Deezer cover")
        path = self._path(url)
        if path.is_file():
            return path.read_bytes()
        with self._slots:
            for wait in (*WAITS, None):
                try:
                    data = self._http(url)
                    break
                except Refused:
                    if wait is None:
                        raise
                    self._sleep(wait)
        self.folder.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return data


def prefetch(
    covers: CoverCache,
    urls: list[str | None],
    *,
    sleep: Callable[[float], None] = time.sleep,
    gap: float = 2.0,
) -> int:
    """Save the Deezer covers not on disk yet, one every `gap` seconds, so they
    show later even when Deezer refuses (e.g. on a VPN). Stops at the first
    refusal: the next round tries again. Returns how many were saved."""
    saved = 0
    for url in dict.fromkeys(u for u in urls if u and COVER.match(u)):
        if covers.has(url):
            continue
        try:
            covers.get(url)
        except Refused:
            break
        except Exception:
            continue
        saved += 1
        sleep(gap)
    return saved
