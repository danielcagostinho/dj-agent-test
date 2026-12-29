"""The tester's account with the app's proxy (worker/), and problem reports.

The developer makes each tester's account (worker/scripts/testers.mjs). The
tester signs in once (Settings → Account, or onboarding); the proxy's token is
kept in account.json (mode 600; the password never is) and sent with every
proxy request, so later launches need no sign-in. A token the proxy refuses
(password reset, account disabled) is dropped and the window asks to sign in
again. Signed in, "Report a problem" sends the tester's note, with the ends of
the app's own logs if they agree, to the proxy, filed under their name.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import ssl
import sys
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

from dj_agent.config import DEFAULT_CONFIG_PATH

APP_DIR = Path(DEFAULT_CONFIG_PATH).parent
DEFAULT_ACCOUNT_PATH = APP_DIR / "account.json"
# Set by the desktop app when it starts the sidecar.
APP_VERSION = os.environ.get("DJ_AGENT_VERSION", "dev")
LOG_LIMIT = 150_000  # characters from the end of each log file
log = logging.getLogger(__name__)


class BadLogin(Exception):
    """Wrong username or password."""


class Unavailable(Exception):
    """The proxy couldn't be reached, or refused for another reason."""


class NotSignedIn(Exception):
    pass


def _post_json(method: str, url: str, headers: dict, body) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url, data=data, method=method, headers={**headers, "Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=20) as res:
        raw = res.read()
        return json.loads(raw) if raw else {}


def unreachable_why(err: BaseException) -> str:
    """Why a request never got an answer, for the tester to act on."""
    reason = err.reason if isinstance(err, urllib.error.URLError) else err
    if isinstance(reason, ssl.SSLCertVerificationError):
        return (
            "this computer didn't trust the sign-in service's certificate: antivirus "
            "or a firewall that checks web traffic can cause this"
        )
    if isinstance(reason, socket.gaierror):
        return "no internet, or the address couldn't be looked up"
    if isinstance(reason, (TimeoutError, socket.timeout)):
        return "it took too long to answer"
    if isinstance(reason, ConnectionRefusedError):
        return "the connection was refused: a firewall or VPN may be blocking it"
    return str(reason) or type(reason).__name__


def proxy_base() -> str:
    from dj_agent.catalogue import PROXY_BASE

    return PROXY_BASE


class Account:
    def __init__(
        self,
        path: str | Path = DEFAULT_ACCOUNT_PATH,
        *,
        base: str | Callable[[], str] = proxy_base,
        http: Callable = _post_json,
        version: str = APP_VERSION,
    ):
        self.path = Path(path)
        self._base = base
        self._http = http
        self._version = version
        self._lock = threading.Lock()
        try:
            self._data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self._data = {}

    @property
    def base(self) -> str:
        return self._base() if callable(self._base) else self._base

    def client(self) -> str:
        """Who's asking, for the proxy: the app, its version and the system."""
        return f"dj-agent-test/{self._version} ({sys.platform})"

    def headers(self) -> dict:
        """For every proxy request: the app's name (Cloudflare refuses Python's
        default), and the sign-in if there is one."""
        h = {"X-DJ-Agent-Client": self.client(), "User-Agent": self.client()}
        token = self._data.get("token")
        if token:
            h["Authorization"] = f"Bearer {token}"
        return h

    def status(self) -> dict:
        return {
            "username": self._data.get("username"),
            "signed_in": bool(self._data.get("token")),
            # Was signed in, and the proxy stopped accepting it.
            "expired": bool(self._data.get("expired")),
        }

    def sign_in(self, username: str, password: str) -> str:
        username = username.strip().lower()
        try:
            got = self._http(
                "POST",
                f"{self.base}/auth/login",
                {"X-DJ-Agent-Client": self.client(), "User-Agent": self.client()},
                {"username": username, "password": password},
            )
        except urllib.error.HTTPError as err:
            if err.code == 401:
                raise BadLogin("wrong username or password") from err
            if err.code == 429:
                raise Unavailable("too many tries: wait a minute") from err
            raise Unavailable(f"the sign-in service answered {err.code}") from err
        except (OSError, ValueError) as err:
            log.warning("sign-in: %r", err)
            raise Unavailable(
                f"couldn't reach the sign-in service ({unreachable_why(err)})"
            ) from err
        self._save({"username": got.get("username") or username, "token": got["token"]})
        return self._data["username"]

    def rejected(self) -> None:
        """The proxy refused the token: forget it, keep the name to sign in again."""
        if not self._data.get("token"):
            return
        self._save({"username": self._data.get("username"), "expired": True})

    def sign_out(self) -> None:
        self._save({})

    def send_report(self, problem: str, note: str, logs: str) -> int | None:
        if not self._data.get("token"):
            raise NotSignedIn("sign in to send a report")
        try:
            got = self._http(
                "POST",
                f"{self.base}/report",
                self.headers(),
                {"problem": problem, "note": note, "logs": logs},
            )
        except urllib.error.HTTPError as err:
            if err.code == 401:
                self.rejected()
                raise NotSignedIn("sign in again to send a report") from err
            if err.code == 429:
                raise Unavailable("that's enough reports for today") from err
            raise Unavailable(f"the report service answered {err.code}") from err
        except (OSError, ValueError) as err:
            raise Unavailable("couldn't reach the report service") from err
        return got.get("id")

    def _save(self, data: dict) -> None:
        with self._lock:
            self._data = data
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(data), encoding="utf-8")
            os.chmod(self.path, 0o600)


def _tail(path: Path, limit: int) -> str | None:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - limit))
            text = f.read().decode("utf-8", "replace")
    except OSError:
        return None
    if size > limit:  # start at a whole line
        text = text.split("\n", 1)[-1]
    return text


def collect_logs(app_dir: str | Path = APP_DIR, *, limit: int = LOG_LIMIT, extra=None) -> str:
    """What a report's logs hold: a few facts about the app, then the end of
    the sidecar's log and of Soulseek's (slskd) log."""
    app_dir = Path(app_dir)
    facts = {"App": f"dj-agent-test {APP_VERSION}", "System": sys.platform, **(extra or {})}
    parts = ["\n".join(f"{k}: {v}" for k, v in facts.items())]
    for name, path in (
        ("sidecar.log", app_dir / "logs" / "sidecar.log"),
        ("slskd.log", app_dir / "slskd" / "slskd.log"),
    ):
        text = _tail(path, limit)
        parts.append(f"== {name} ==\n{text if text is not None else '(none)'}")
    return "\n\n".join(parts)


_current: Account | None = None


def current() -> Account:
    """The app's account (one per sidecar), made on first use."""
    global _current
    if _current is None:
        _current = Account()
    return _current
