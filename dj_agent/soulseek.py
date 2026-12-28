"""Soulseek, through the app's own slskd (`slskd_runtime`): behind the feature
flag `Config.features["soulseek"]`, off by default.

The user enters a Soulseek name and password in Settings (kept in slskd.json,
mode 600); the sidecar runs slskd signed in with them. The app shows slskd's own
web app in its Soulseek page (signed in by the main process), where the user
searches and downloads; a wishlist track's Soulseek button starts that search
for them. slskd saves downloads into the staging folder, where the arrival
notification and "Add to library" take over. What users download is their
responsibility.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

DEFAULT_SETTINGS_PATH = Path(DEFAULT_CONFIG_PATH).parent / "slskd.json"


def _http(method: str, url: str, headers: dict, body) -> dict | list:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url, data=data, method=method, headers={**headers, "Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=15) as res:
        raw = res.read()
        return json.loads(raw) if raw else {}


class SlskdClient:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        *,
        http: Callable | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self._base = base_url.rstrip("/")
        self._headers = {"X-API-Key": api_key}
        self._http = http or (lambda *a: _http(*a))  # looked up per call
        self._sleep = sleep

    def _call(self, method: str, path: str, body=None):
        return self._http(method, f"{self._base}/api/v0{path}", self._headers, body)

    def server(self) -> dict:
        """Soulseek connection state: {isConnected, isLoggedIn, state, …}."""
        return self._call("GET", "/server")

    def start_search(self, want: dict) -> str:
        """Start a search for a track; its id, for slskd's /searches/<id> page."""
        return self._call("POST", "/searches", {"searchText": search_text(want)})["id"]

    def results(self, search_id: str, timeout: float = 30.0) -> list[dict]:
        """Wait for a search to finish (up to `timeout`), then its responses."""
        waited = 0.0
        state: dict = {}
        while waited < timeout:
            state = self._call("GET", f"/searches/{search_id}")
            if state.get("isComplete") or "Completed" in str(state.get("state", "")):
                break
            self._sleep(2.0)
            waited += 2.0
        responses = self._call("GET", f"/searches/{search_id}/responses") or []
        # Stopped early, slskd says it's done (with how many answered) a moment
        # before it hands the files over: ask again for up to ~3s.
        for _ in range(10):
            if responses or not state.get("responseCount"):
                break
            self._sleep(0.3)
            responses = self._call("GET", f"/searches/{search_id}/responses") or []
        return responses

    def search_state(self, search_id: str) -> dict:
        return self._call("GET", f"/searches/{search_id}")

    def download(self, username: str, filename: str, size: int) -> None:
        """Queue a file from a peer (it lands in slskd's downloads folder)."""
        self._call(
            "POST",
            f"/transfers/downloads/{urllib.parse.quote(username, safe='')}",
            [{"filename": filename, "size": size}],
        )

    def downloads(self) -> list[dict]:
        """slskd's downloads, by peer: [{username, directories: [{files}]}]."""
        return self._call("GET", "/transfers/downloads") or []

    def cancel_download(self, username: str, filename: str) -> bool:
        """Cancel a peer's file being downloaded (slskd knows it by its own
        id). False if slskd has no such download."""
        for u in self.downloads():
            if u.get("username") != username:
                continue
            for d in u.get("directories") or []:
                for f in d.get("files") or []:
                    if f.get("filename") == filename and f.get("id"):
                        user = urllib.parse.quote(username, safe="")
                        self._call("DELETE", f"/transfers/downloads/{user}/{f['id']}")
                        return True
        return False

    def stop_search(self, search_id: str) -> None:
        """End a search now; what's come in so far becomes its results."""
        self._call("PUT", f"/searches/{search_id}")

    def delete_search(self, search_id: str) -> None:
        """Remove a search from slskd (stopping it first if it's still going:
        removing a running search upsets slskd's database)."""
        state = self._call("GET", f"/searches/{search_id}")
        if not state.get("isComplete"):
            self.stop_search(search_id)
            for _ in range(10):
                if self._call("GET", f"/searches/{search_id}").get("isComplete"):
                    break
                self._sleep(0.3)
        self._call("DELETE", f"/searches/{search_id}")

    def web_token(self, username: str, password: str) -> str:
        """A sign-in token for slskd's own web app (the app's Soulseek page)."""
        return self._call("POST", "/session", {"username": username, "password": password})["token"]


# Version words every cut has (or that an extended cut covers): left out of
# searches, since Soulseek only finds files whose names have every word.
_PLAIN_VERSION = {
    "remix",
    "mix",
    "edit",
    "original",
    "extended",
    "radio",
    "club",
    "version",
    "rework",
}


def search_text(want: dict) -> str:
    """Soulseek search words for a track: the first artist, the title, and the
    version's distinctive words ("Joseph Capriati" of "Joseph Capriati Remix"),
    without punctuation."""
    from dj_agent.suggestions import split_artists

    artists = split_artists(want.get("artist") or "")
    words = [artists[0] if artists else (want.get("artist") or ""), want.get("title") or ""]
    words += [w for w in (want.get("version") or "").split() if w.lower() not in _PLAIN_VERSION]
    # Just the words: file names often leave punctuation out, and a "-" before
    # a word means "without it" to Soulseek. "Don't" → "Don" (the "t" left
    # over is no use); accented letters stay.
    tokens = re.sub(r"[^\w\s]|_", " ", " ".join(words)).split()
    return " ".join(t for t in tokens if len(t) > 1 or t.isdigit())


# "Acapella", "Acappella", "A Cappella", "Accapella", "Vocals Only" (and a
# "Version" after it), with the brackets or dash it sits in.
_ACAPELLA = re.compile(
    r"\s*(?:[-\u2013]\s*)?[(\[]?\s*\b(?:a\s?c+ap+el+a|vocals?\s+only)\b(?:\s+version)?\s*[)\]]?",
    re.IGNORECASE,
)


def without_acapella(want: dict) -> dict | None:
    """The original of an acapella ("Glue (Acapella)" → "Glue", "X Remix
    Acapella" → "X Remix"), to look for when nobody has the acapella; None if
    it isn't one. Without the wish's uri: the original isn't the wish, so
    finding or downloading it confirms nothing."""
    title, version = str(want.get("title") or ""), str(want.get("version") or "")
    if not (_ACAPELLA.search(title) or _ACAPELLA.search(version)):
        return None
    title = _ACAPELLA.sub("", title).strip(" -\u2013")
    version = _ACAPELLA.sub("", version).strip(" -\u2013")
    if not title:
        return None
    return {**want, "title": title, "version": version, "uri": None}


def load_settings(path: str | Path = DEFAULT_SETTINGS_PATH) -> dict:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_settings(
    username: str,
    password: str,
    *,
    path: str | Path = DEFAULT_SETTINGS_PATH,
) -> dict:
    """Keep the Soulseek sign-in (mode 600: it holds a password)."""
    username = username.strip()
    if not username or not password:
        raise ValueError("enter your Soulseek name and password")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    settings = {
        **load_settings(path),  # keeps the downloads folder choice
        "username": username,
        "password": password,
    }
    path.write_text(json.dumps(settings), encoding="utf-8")
    os.chmod(path, 0o600)
    return settings


def set_share(folder: str | None, *, path: str | Path = DEFAULT_SETTINGS_PATH) -> dict:
    """The folder shared with other Soulseek users, or None to share nothing."""
    if folder is not None and not Path(folder).is_dir():
        raise ValueError("that folder doesn't exist")
    path = Path(path)
    settings = {**load_settings(path), "share": folder}
    settings.pop("share_library", None)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(settings), encoding="utf-8")
    os.chmod(path, 0o600)
    return settings


def set_downloads(
    folder: str | None, *, keep_folders: bool = False, path: str | Path = DEFAULT_SETTINGS_PATH
) -> dict:
    """Where Soulseek saves downloads (a folder, or None for the Staging folder),
    and whether to keep the sharer's folders (else just the file)."""
    if folder is not None and not Path(folder).is_dir():
        raise ValueError("that folder doesn't exist")
    path = Path(path)
    settings = {**load_settings(path), "downloads": folder, "keep_folders": keep_folders}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(settings), encoding="utf-8")
    os.chmod(path, 0o600)
    return settings


def set_blocked(username: str, on: bool, *, path: str | Path = DEFAULT_SETTINGS_PATH) -> dict:
    """Block a Soulseek user (their files are never offered) or unblock them.
    Names are compared ignoring case."""
    name = username.strip()
    if not name:
        raise ValueError("enter a Soulseek username")
    path = Path(path)
    settings = load_settings(path)
    kept = [u for u in settings.get("blocked") or [] if u.lower() != name.lower()]
    settings["blocked"] = sorted([*kept, name.lower()] if on else kept)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(settings), encoding="utf-8")
    os.chmod(path, 0o600)
    return settings


def blocked_users(path: str | Path = DEFAULT_SETTINGS_PATH) -> set[str]:
    """The blocked Soulseek users, lowercased."""
    return {u.lower() for u in load_settings(path).get("blocked") or []}


def drop_blocked(rows: list[dict], blocked: set[str]) -> list[dict]:
    """Search responses (or ranked results) without blocked users' files."""
    if not blocked:
        return rows
    return [r for r in rows if (r.get("username") or "").lower() not in blocked]


AUDIO = {".flac", ".wav", ".aiff", ".aif", ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".alac"}


def _free(dest: Path) -> Path:
    """`dest`, or "name (2).ext", "name (3).ext"… if it's taken."""
    if not dest.exists():
        return dest
    n = 2
    while (candidate := dest.with_name(f"{dest.stem} ({n}){dest.suffix}")).exists():
        n += 1
    return candidate


def collect(inbox: str | Path, dest: str | Path) -> list[Path]:
    """Move finished downloads (slskd only puts complete files in `inbox`) into
    `dest` as just the file, not the sharer's folders. Music files only; never
    overwrites (a taken name gets " (2)"); emptied folders are removed."""
    return [target for _, target in collect_named(inbox, dest)]


def collect_named(inbox: str | Path, dest: str | Path) -> list[tuple[str, Path]]:
    """`collect`, saying what each file was called in the inbox."""
    inbox, dest = Path(inbox), Path(dest)
    if not inbox.is_dir() or not dest.is_dir():
        return []
    moved = []
    for f in sorted(inbox.rglob("*")):
        if f.is_file() and f.suffix.lower() in AUDIO:
            target = _free(dest / f.name)
            shutil.move(str(f), target)
            moved.append((f.name, target))
    for d in sorted((p for p in inbox.rglob("*") if p.is_dir()), key=lambda p: -len(p.parts)):
        with contextlib.suppress(OSError):
            d.rmdir()  # only if empty
    return moved


def download_state(transfer: dict) -> dict:
    """An slskd transfer, for the window: queued / downloading (percent) /
    done / failed (with slskd's reason)."""
    state = str(transfer.get("state") or "")
    if "Succeeded" in state:
        out = {"state": "done"}
    elif "Completed" in state:  # Rejected, Errored, Cancelled, TimedOut
        reason = transfer.get("exception") or state.split(",")[-1].strip()
        out = {"state": "failed", "reason": str(reason).removeprefix("Transfer rejected: ")}
    else:
        # Downloading only once bytes are coming in: until then (requested,
        # queued, initializing) it's waiting. The share is worked out from the
        # bytes received, not slskd's percentComplete, which can read high
        # before any data arrives (e.g. resuming a partial file).
        size = transfer.get("size") or 0
        got = transfer.get("bytesTransferred") or 0
        if "InProgress" in state and got > 0 and size > 0:
            return {"state": "downloading", "percent": min(99, round(got * 100 / size))}
        return {"state": "queued", "percent": 0}
    out["percent"] = 100 if out["state"] == "done" else 0
    return out


class ArrivalLog:
    """When each file came in from Soulseek (by its path where it landed), so
    Staging can say so. Entries for files no longer there are dropped."""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        try:
            self._data: dict[str, float] = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self._data = {}

    @property
    def version(self) -> int:
        """Changes whenever an arrival is recorded."""
        return len(self._data) + int(sum(self._data.values()))

    def add(self, paths: list[Path], now: float) -> None:
        if not paths:
            return
        for p in paths:
            self._data[str(p)] = now
        self._data = {k: v for k, v in self._data.items() if Path(k).exists()}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self._data), encoding="utf-8")

    def when(self, path: str) -> float | None:
        return self._data.get(path)


def backfill_arrivals(log: ArrivalLog, downloads: list[dict], target: str | Path) -> None:
    """Tag files slskd finished downloading before the log existed: a succeeded
    transfer whose file name is in `target` (where the collector put it)."""
    from datetime import datetime

    target = Path(target)
    found = {}
    for user in downloads or []:
        for d in user.get("directories") or []:
            for f in d.get("files") or []:
                if "Succeeded" not in str(f.get("state")):
                    continue
                name = re.split(r"[\\/]", f.get("filename") or "")[-1]
                path = target / name
                if not name or not path.is_file() or log.when(str(path)) is not None:
                    continue
                try:
                    at = datetime.fromisoformat(
                        str(f.get("endedAt")).replace("Z", "+00:00")
                    ).timestamp()
                except ValueError:
                    at = path.stat().st_mtime
                found[path] = at
    for path, at in found.items():
        log.add([path], at)
