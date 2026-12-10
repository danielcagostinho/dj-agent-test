"""Local event history: what happened in the library, and when.

An append-only JSON Lines file of events (tracks added, removed, played) that a
future year-in-review is computed from. History can't be reconstructed after the
fact, so it's recorded from now on. It never leaves the machine.

Events carry a track's identity (artist, title, version, format), never its file
path: the history is about tracks, not where they live on disk. Paths stay only
in the snapshot used to spot additions and removals between scans.
"""

from __future__ import annotations

import contextlib
import json
import time
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

_APP_DIR = Path(DEFAULT_CONFIG_PATH).parent
DEFAULT_HISTORY_PATH = _APP_DIR / "history.jsonl"
DEFAULT_SNAPSHOT_PATH = _APP_DIR / "library_snapshot.json"

_IDENTITY = ("artist", "title", "version", "format")


def _identity(track: dict) -> dict:
    return {k: track.get(k) or "" for k in _IDENTITY}


class History:
    def __init__(
        self,
        history_path: str | Path = DEFAULT_HISTORY_PATH,
        snapshot_path: str | Path = DEFAULT_SNAPSHOT_PATH,
    ):
        self._history = Path(history_path)
        self._snapshot = Path(snapshot_path)

    # ---- writing -------------------------------------------------------------

    def _append(self, events: list[dict]) -> None:
        if not events:
            return
        self._history.parent.mkdir(parents=True, exist_ok=True)
        with self._history.open("a", encoding="utf-8") as f:
            for e in events:
                f.write(json.dumps(e, ensure_ascii=False) + "\n")

    def record_play(self, track: dict, *, now: float | None = None) -> None:
        """A track was played in the app's player."""
        self._append([{"type": "track_played", "ts": now or time.time(), **_identity(track)}])

    def sync_library(self, root: str, tracks: list[dict], *, now: float | None = None) -> None:
        """Compare a fresh library scan with the last one and record what changed.

        `tracks` are dicts with path, artist, title, version, format and mtime.
        The first scan of a library folder backfills every file as added at its
        modification time (marked backfill), so history covers the time before the
        app was installed, as well as files' dates allow. Switching to a different
        library folder backfills the new one rather than reporting the old one's
        files as removed.
        """
        now = now or time.time()
        snap = self._load_snapshot()
        current = {t["path"]: t for t in tracks}

        if snap.get("root") != root:
            events = [
                {
                    "type": "track_added",
                    "ts": t.get("mtime") or now,
                    "backfill": True,
                    **_identity(t),
                }
                for t in sorted(tracks, key=lambda t: t.get("mtime") or now)
            ]
        else:
            known: dict[str, dict] = snap.get("files", {})
            events = [
                {"type": "track_added", "ts": now, **_identity(t)}
                for path, t in current.items()
                if path not in known
            ] + [
                {"type": "track_removed", "ts": now, **_identity(t)}
                for path, t in known.items()
                if path not in current
            ]

        self._append(events)
        if events or snap.get("root") != root:
            self._save_snapshot(root, current)

    # ---- reading -------------------------------------------------------------

    def events(self) -> list[dict]:
        """Every recorded event, oldest first in write order. Unreadable lines
        (a crash mid-write, a hand edit) are skipped."""
        if not self._history.exists():
            return []
        out = []
        for line in self._history.read_text(encoding="utf-8").splitlines():
            with contextlib.suppress(json.JSONDecodeError):
                out.append(json.loads(line))
        return out

    # ---- snapshot --------------------------------------------------------------

    def _load_snapshot(self) -> dict:
        try:
            return json.loads(self._snapshot.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}

    def _save_snapshot(self, root: str, current: dict[str, dict]) -> None:
        files = {path: _identity(t) for path, t in current.items()}
        self._snapshot.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._snapshot.with_suffix(".tmp")
        tmp.write_text(json.dumps({"root": root, "files": files}), encoding="utf-8")
        tmp.replace(self._snapshot)
