"""The app's own slskd: started and stopped by the sidecar, so users never run
Soulseek themselves (macOS and Windows).

The bundled slskd (desktop/scripts/fetch-slskd.mjs; folder given by
`DJ_AGENT_SLSKD_DIR`) runs with its data in the app's folder, listening on
127.0.0.1 only, on a free port, with fresh secrets each launch: an API key
(for the sidecar) and a web login (for the app's embedded slskd page, which the
main process signs in). The user's Soulseek name and password come from
Settings (slskd.json, mode 600) and are passed in the environment, never on
the command line. Downloads go to the staging folder; nothing is shared unless
the user turns sharing on. A pid file lets a later launch stop a copy left
behind by a crash.
"""

from __future__ import annotations

import os
import re
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

EXE = "slskd.exe" if sys.platform == "win32" else "slskd"


def bundled_dir() -> Path | None:
    """Where the bundled slskd lives, if this build has it."""
    env = os.environ.get("DJ_AGENT_SLSKD_DIR")
    candidates = [Path(env)] if env else []
    candidates.append(
        Path(__file__).resolve().parents[1] / "desktop" / "vendor" / "slskd" / "current"
    )
    for d in candidates:
        if (d / EXE).is_file():
            return d
    return None


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


SOULSEEK_PORT = 50300  # slskd's usual port for peers to connect to


def _soulseek_port(preferred: int = SOULSEEK_PORT) -> int:
    """The port peers connect to: slskd's usual one, unless another Soulseek
    program (or a copy of slskd) has it, when slskd would fail to start."""
    for port in (preferred, 0):
        with socket.socket() as s:
            try:
                s.bind(("0.0.0.0", port))
            except OSError:
                continue
            return s.getsockname()[1]
    return preferred


def _is_ours(pid: int) -> bool:
    """Is process `pid` an slskd (so a stale pid file is safe to act on)?"""
    try:
        if sys.platform == "win32":
            out = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                capture_output=True,
                text=True,
                timeout=5,
            ).stdout
        else:
            out = subprocess.run(
                ["ps", "-p", str(pid), "-o", "comm="], capture_output=True, text=True, timeout=5
            ).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return "slskd" in out.lower()


def _copies(exe: Path) -> list[int]:
    """Processes running this slskd executable (the app's own bundled copy):
    ones a crash or an older launch left behind."""
    target = str(exe).lower()
    try:
        if sys.platform == "win32":
            out = subprocess.run(
                [
                    "powershell",
                    "-NoProfile",
                    "-Command",
                    "Get-CimInstance Win32_Process -Filter \"Name='slskd.exe'\" | "
                    'ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)" }',
                ],
                capture_output=True,
                text=True,
                timeout=15,
                creationflags=0x08000000,  # no console window
            ).stdout
            rows = [line.split("|", 1) for line in out.splitlines() if "|" in line]
        else:
            out = subprocess.run(
                ["ps", "-axo", "pid=,command="], capture_output=True, text=True, timeout=5
            ).stdout
            rows = [line.strip().split(None, 1) for line in out.splitlines() if line.strip()]
    except (OSError, subprocess.SubprocessError):
        return []
    pids = []
    for row in rows:
        if len(row) == 2 and row[0].strip().isdigit() and row[1].strip().lower().startswith(target):
            pids.append(int(row[0]))
    return [p for p in pids if p != os.getpid()]


def _kill(pid: int) -> None:
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=10
            )
        else:
            os.kill(pid, 15)
    except (OSError, subprocess.SubprocessError):
        pass


class SlskdRuntime:
    """One slskd child process."""

    def __init__(
        self,
        app_dir: str | Path,
        *,
        binary_dir: Path | None = None,
        popen: Callable = subprocess.Popen,
        port: Callable[[], int] = _free_port,
        ready: Callable[[str, str], bool] | None = None,
        listen_port: Callable[[], int] = _soulseek_port,
        copies: Callable[[Path], list[int]] = _copies,
    ):
        self.app_dir = Path(app_dir)
        self.binary_dir = binary_dir
        self._popen = popen
        self._port = port
        self._listen_port = listen_port
        self._copies = copies
        self._ready = ready or _answers
        self._log_from = 0  # where this launch's lines start in slskd.log
        self.proc = None
        self.base_url: str | None = None
        self.api_key: str | None = None
        self.web_login: tuple[str, str] | None = None
        self.username: str | None = None

    @property
    def pid_file(self) -> Path:
        return self.app_dir / "slskd.pid"

    def running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def clear_stale(self) -> None:
        """Stop an slskd a crashed launch left behind."""
        try:
            pid = int(self.pid_file.read_text().strip())
        except (OSError, ValueError):
            return
        if pid != os.getpid() and _is_ours(pid):
            _kill(pid)
        self.pid_file.unlink(missing_ok=True)

    def start(
        self, *, username: str, password: str, downloads: str, share: str | None = None
    ) -> None:
        """Start slskd signed in to Soulseek as `username`, saving into `downloads`."""
        self.stop()
        exe_dir = self.binary_dir or bundled_dir()
        if exe_dir is None:
            raise FileNotFoundError("this build doesn't include slskd")
        (self.app_dir / "incomplete").mkdir(parents=True, exist_ok=True)
        Path(downloads).mkdir(parents=True, exist_ok=True)  # slskd needs both to exist
        self.clear_stale()
        # Any other copy of the app's slskd still running (its pid file was
        # lost, e.g. overwritten by a launch that failed because of it).
        for pid in self._copies(Path(exe_dir) / EXE):
            _kill(pid)
        port = self._port()
        self.api_key = secrets.token_urlsafe(32)
        self.web_login = ("dj-agent", secrets.token_urlsafe(24))
        env = {
            **os.environ,
            # The app's own folder and name, not slskd's defaults: a slskd the
            # user runs themselves uses those, and two copies with one name
            # refuse to run together ("An instance of slskd is already running").
            "SLSKD_APP_DIR": str(self.app_dir),
            "SLSKD_INSTANCE_NAME": "dj-agent-test",
            "SLSKD_HTTP_IP_ADDRESS": "127.0.0.1",
            "SLSKD_HTTP_PORT": str(port),
            "SLSKD_NO_HTTPS": "true",
            "SLSKD_NO_VERSION_CHECK": "true",
            "SLSKD_NO_LOGO": "true",
            "SLSKD_REMOTE_CONFIGURATION": "false",
            "SLSKD_API_KEY": f"cidr=127.0.0.1/32,::1/128;{self.api_key}",
            "SLSKD_USERNAME": self.web_login[0],
            "SLSKD_PASSWORD": self.web_login[1],
            "SLSKD_JWT_KEY": secrets.token_urlsafe(48),
            "SLSKD_SLSK_USERNAME": username,
            "SLSKD_SLSK_PASSWORD": password,
            "SLSKD_DOWNLOADS_DIR": str(downloads),
            "SLSKD_INCOMPLETE_DIR": str(self.app_dir / "incomplete"),
            "SLSKD_SLSK_LISTEN_PORT": str(self._listen_port()),
        }
        if share:
            env["SLSKD_SHARED_DIR"] = str(share)  # else nothing is shared
        flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}  # no console
        log_path = self.app_dir / "slskd.log"
        self._log_from = log_path.stat().st_size if log_path.exists() else 0
        with open(log_path, "ab") as log:
            self.proc = self._popen(
                [str(Path(exe_dir) / EXE)],
                cwd=str(exe_dir),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                **flags,
            )
        self.pid_file.write_text(str(self.proc.pid))
        self.base_url = f"http://127.0.0.1:{port}"
        self.username = username

    @property
    def log_path(self) -> Path:
        return self.app_dir / "slskd.log"

    def _new_log(self) -> str:
        """What slskd has logged since this start."""
        try:
            with open(self.log_path, "rb") as f:
                f.seek(self._log_from)
                return f.read().decode("utf-8", "replace")
        except OSError:
            return ""

    def failure_reason(self) -> str | None:
        """The last fatal or error line slskd logged since this start, without
        its time stamp; None if it logged none."""
        found = None
        for line in self._new_log().splitlines():
            m = re.match(r"\[[\d:.]+ (?:FTL|ERR)\]\s*(.+)", line.strip())
            if m:
                found = m.group(1).strip()
            elif "already running" in line:
                found = line.strip()
        return found[:240] if found else None

    def login_rejected(self) -> bool:
        """Soulseek turned down the name and password since this start (and
        hasn't let them in since)."""
        text = self._new_log()
        return text.rfind("INVALIDPASS") > text.rfind("Logged in to the Soulseek server")

    def wait_ready(self, timeout: float = 30.0) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not self.running():
                return False
            if self._ready(self.base_url or "", self.api_key or ""):
                return True
            time.sleep(0.5)
        return False

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None
        self.base_url = self.api_key = self.web_login = self.username = None
        self.pid_file.unlink(missing_ok=True)


def _answers(base_url: str, api_key: str) -> bool:
    req = urllib.request.Request(f"{base_url}/api/v0/application", headers={"X-API-Key": api_key})
    try:
        with urllib.request.urlopen(req, timeout=2) as res:
            return res.status == 200
    except (OSError, urllib.error.URLError):
        return False
