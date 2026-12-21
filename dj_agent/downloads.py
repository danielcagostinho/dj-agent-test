"""Downloads the user starts in the app (or on slskd's own Soulseek page), followed from Soulseek into Staging
and on into the library, for the window's Downloads panel.

Each is kept by its peer and file (slskd's names for the transfer), with the
track it's meant to be. When the collector moves a finished file into Staging,
the download oldest-first with that file name is the one that landed; when
Staging's Approve moves it into the library, that's noted too. In the app's
own downloads.json; the newest 100 are kept.
"""

from __future__ import annotations

import json
import threading
import uuid
from pathlib import Path

KEEP = 100


def file_name(filename: str) -> str:
    """A peer's file path (either slash) to just its name."""
    return filename.replace("\\", "/").rsplit("/", 1)[-1]


class ProgressWatch:
    """When each download last got new bytes (in memory: a restart starts the
    count again), to tell a stuck one from a slow one."""

    def __init__(self):
        self._lock = threading.Lock()
        self._seen: dict[str, tuple[int, float]] = {}

    def stalled(self, key: str, got: int, *, started_at: float, now: float) -> float:
        """Seconds since `key` last got new bytes (since it was started, if
        none have come in yet)."""
        with self._lock:
            last = self._seen.get(key)
            if last is None or last[0] != got:
                last = (got, started_at if got == 0 else now)
                self._seen[key] = last
            return max(0.0, now - last[1])


class TabDownloads:
    """Downloads started on slskd's own page (the Soulseek tab), which the app
    didn't ask for. What slskd lists the first time it's asked (its history
    from before this launch) is left out; anything that appears after is
    new. In memory: slskd keeps its history, so the next launch starts from
    it again."""

    def __init__(self):
        self._lock = threading.Lock()
        self._seen: set[tuple[str, str]] | None = None

    def new(self, keys: list[tuple[str, str]]) -> list[tuple[str, str]]:
        """Of slskd's (peer, file) downloads, the ones not seen before."""
        with self._lock:
            if self._seen is None:
                self._seen = set(keys)
                return []
            fresh = [k for k in dict.fromkeys(keys) if k not in self._seen]
            self._seen.update(fresh)
            return fresh


class DownloadLog:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self._lock = threading.Lock()
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            self._items: list[dict] = [d for d in data if isinstance(d, dict) and d.get("id")]
        except (OSError, ValueError, TypeError):
            self._items = []

    def _save(self) -> None:
        self._items = self._items[-KEEP:]
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._items), encoding="utf-8")
        tmp.replace(self.path)

    def add(
        self,
        username: str,
        filename: str,
        size: int,
        want: dict,
        *,
        uri: str | None = None,
        set_id: str | None = None,
        now: float,
    ) -> dict:
        with self._lock:
            # Asked again while it's on its way: slskd makes it one transfer,
            # so it's the same download (one file will land).
            pending = next(
                (
                    x
                    for x in self._items
                    if x["username"] == username
                    and x["filename"] == filename
                    and not x.get("path")
                    and not x.get("dismissed")
                ),
                None,
            )
            if pending:
                return dict(pending)
        d = {
            "id": uuid.uuid4().hex[:12],
            "username": username,
            "filename": filename,
            "name": file_name(filename),
            "size": size,
            "artist": want.get("artist") or "",
            "title": want.get("title") or "",
            "version": want.get("version") or "",
            "uri": uri,
            "set_id": set_id,
            "started_at": now,
        }
        with self._lock:
            self._items.append(d)
            self._save()
        return dict(d)

    def knows(self, username: str, filename: str) -> bool:
        """This download is on the list (or was, before being dismissed)."""
        with self._lock:
            return any(x["username"] == username and x["filename"] == filename for x in self._items)

    def forget(self, download_id: str) -> None:
        """Take back a download slskd refused (it never started)."""
        with self._lock:
            self._items = [x for x in self._items if x["id"] != download_id]
            self._save()

    def landed(self, moved: list[tuple[str, Path]], now: float) -> None:
        """Files the collector moved in: (the name it had, where it is now)."""
        if not moved:
            return
        with self._lock:
            for name, target in moved:
                waiting = [x for x in self._items if x["name"] == name and not x.get("path")]
                # The oldest one still on the panel, else the oldest.
                d = next((x for x in waiting if not x.get("dismissed")), None) or next(
                    iter(waiting), None
                )
                if not d:
                    continue
                # Rows for the same transfer (asked for twice, before that was
                # one download) all landed with it.
                for x in waiting:
                    if x is d or (
                        x["username"] == d["username"] and x["filename"] == d["filename"]
                    ):
                        x["path"] = str(target)
                        x["landed_at"] = now
            self._save()

    def approved(self, staging_path: str, library_path: str, now: float) -> None:
        """Staging's Approve moved this file into the library."""
        with self._lock:
            for d in self._items:
                if d.get("path") == staging_path and not d.get("approved_at"):
                    d["library_path"] = library_path
                    d["approved_at"] = now
                    self._save()
                    return

    def dismiss(self, download_id: str) -> bool:
        with self._lock:
            d = next((x for x in self._items if x["id"] == download_id), None)
            if not d:
                return False
            d["dismissed"] = True
            self._save()
            return True

    def items(self) -> list[dict]:
        """Newest first, leaving out dismissed ones."""
        with self._lock:
            return [dict(d) for d in reversed(self._items) if not d.get("dismissed")]
