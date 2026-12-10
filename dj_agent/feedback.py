"""How often testers can send the developer a report from inside the app.

The report itself is sent by the app's window (the free form service only
accepts browser submissions); the sidecar only hands out send slots, so the limit
holds across restarts: at most one report every couple of minutes and a few a
day. This stops accidental floods, not a determined abuser (the form key ships in
a public app either way).
"""

from __future__ import annotations

import contextlib
import json
import time
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_FEEDBACK_PATH = Path(DEFAULT_CONFIG_PATH).parent / "feedback.json"
DAY = 86_400


class FeedbackThrottle:
    def __init__(
        self,
        path: str | Path = DEFAULT_FEEDBACK_PATH,
        *,
        min_gap: int = 120,
        per_day: int = 3,
    ):
        self._path = Path(path)
        self._min_gap = min_gap
        self._per_day = per_day

    def _sent(self) -> list[float]:
        try:
            return [float(t) for t in json.loads(self._path.read_text())["sent"]]
        except (OSError, ValueError, KeyError, TypeError):
            return []

    def reserve(self, *, now: float | None = None) -> tuple[bool, int]:
        """Claim a send slot. Returns (allowed, seconds to wait if not)."""
        now = time.time() if now is None else now
        recent = sorted(t for t in self._sent() if now - t < DAY)
        if recent and now - recent[-1] < self._min_gap:
            return False, int(self._min_gap - (now - recent[-1]))
        if len(recent) >= self._per_day:
            return False, int(DAY - (now - recent[0]))
        recent.append(now)
        with contextlib.suppress(OSError):
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._path.write_text(json.dumps({"sent": recent}))
        return True, 0
