"""Noticing a newer release of the app, to point testers to it.

Asks GitHub's public releases API for the latest published release (no key,
nothing about the user sent), at most every 15 minutes. The window compares it
with its own version and links to the releases page.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.request
from collections.abc import Callable

REPO = "danielcagostinho/dj-agent-releases"
API = f"https://api.github.com/repos/{REPO}/releases/latest"
PAGE = f"https://github.com/{REPO}/releases/latest"
CHECK_EVERY = 15 * 60


def _parts(version: str) -> tuple[int, ...] | None:
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", (version or "").strip())
    return tuple(int(x) for x in m.groups()) if m else None


def is_newer(candidate: str, current: str) -> bool:
    a, b = _parts(candidate), _parts(current)
    return bool(a and b and a > b)


def _get_json(url: str) -> dict:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "dj-agent-test", "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read().decode("utf-8"))


class UpdateChecker:
    def __init__(
        self,
        *,
        http: Callable[[str], dict] = _get_json,
        clock: Callable[[], float] = time.time,
    ):
        self._http = http
        self._clock = clock
        self._lock = threading.Lock()
        self._checked_at: float | None = None
        self._latest: dict | None = None

    def latest(self) -> dict | None:
        """{version, url} of the latest release, or None if unknown."""
        with self._lock:
            now = self._clock()
            if self._checked_at is not None and now - self._checked_at < CHECK_EVERY:
                return self._latest
            self._checked_at = now
            try:
                tag = self._http(API).get("tag_name") or ""
            except Exception:
                return self._latest  # offline or GitHub busy: try again later
            version = tag.removeprefix("desktop-v").removeprefix("v")
            self._latest = {"version": version, "url": PAGE} if _parts(version) else None
            return self._latest
