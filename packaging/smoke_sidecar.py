"""Smoke-test the frozen sidecar the way a first launch uses it.

Starts packaging/dist/dj-agent-api with an empty home folder, then: the API
refuses anything but the app's own window, both folders can be set, and
generated tracks show up and play in each (including the libsndfile path the
player's waveform uses). Exits non-zero on the first failure. Used in CI on
macOS and Windows, where the Windows build can't be tried by hand.

    python packaging/smoke_sidecar.py
"""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
EXE = (
    ROOT
    / "packaging"
    / "dist"
    / "dj-agent-api"
    / ("dj-agent-api.exe" if sys.platform == "win32" else "dj-agent-api")
)
PORT = 8799
BASE = f"http://127.0.0.1:{PORT}"
TOKEN = secrets.token_hex(16)  # what Electron would generate per launch


def call(
    method: str,
    path: str,
    body: dict | None = None,
    *,
    token: str | None = TOKEN,
    host: str | None = None,
) -> tuple[int, bytes]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("content-type", "application/json")
    if token is not None:
        req.add_header("X-DJ-Agent-Token", token)
    if host is not None:
        req.add_header("Host", host)
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def check(cond: bool, what: str) -> None:
    print(("ok   " if cond else "FAIL ") + what, flush=True)
    if not cond:
        raise SystemExit(1)


def main() -> None:
    # Windows consoles default to cp1252, which can't print the check labels'
    # arrows and dashes — print UTF-8 everywhere.
    sys.stdout.reconfigure(encoding="utf-8")
    tmp = Path(tempfile.mkdtemp(prefix="dj-smoke-"))
    home, lib, staging = tmp / "home", tmp / "lib", tmp / "staging"
    for d in (home, lib, staging):
        d.mkdir()
    env = {
        **os.environ,
        "HOME": str(home),
        "USERPROFILE": str(home),  # Path.home() on Windows
        "DJ_AGENT_API_TOKEN": TOKEN,
    }
    proc = subprocess.Popen([str(EXE), "--port", str(PORT)], env=env)
    try:
        start = time.time()
        while time.time() - start < 180:
            try:
                if call("GET", "/api/health")[0] == 200:
                    break
            except OSError:
                time.sleep(0.5)
        else:
            check(False, "sidecar came up within 180s")
        print(f"     ready after {time.time() - start:.1f}s")

        check(call("GET", "/api/settings", token=None)[0] == 401, "no token → refused")
        check(call("GET", "/api/settings", token="guess")[0] == 401, "wrong token → refused")
        status = call("GET", "/api/settings", host=f"evil.example:{PORT}")[0]
        check(status == 400, "foreign Host (DNS rebinding) → refused")
        check(call("GET", "/openapi.json")[0] == 404, "no API docs")

        status, _ = call(
            "PUT", "/api/settings/folders", {"library_path": str(lib), "staging_path": str(staging)}
        )
        check(status == 200, "set the library + staging folders")

        sr = 44100
        t = np.arange(sr * 20) / sr
        audio = 0.3 * np.sin(2 * np.pi * 440 * t) * (np.sin(2 * np.pi * 2 * t) > 0)
        track = lib / "Test Artist - Test Track.wav"
        sf.write(track, audio.astype("float32"), sr)
        # Most real libraries are MP3 — decoding it is the libsndfile path most
        # likely to differ between platforms.
        mp3 = lib / "Mp3 Artist - Mp3 Track.mp3"
        sf.write(mp3, audio.astype("float32"), sr, format="MP3")

        rows = json.loads(call("GET", "/api/library")[1])["rows"]
        artists = sorted(r["artist"] for r in rows)
        check(artists == ["Mp3 Artist", "Test Artist"], "library lists the WAV + MP3")
        for f in (track, mp3):
            q = urllib.parse.quote(str(f))
            kind = f.suffix[1:].upper()
            check(call("GET", f"/api/audio?path={q}")[0] == 200, f"{kind} streams")
            status, body = call("GET", f"/api/waveform?path={q}")
            check(status == 200 and json.loads(body), f"{kind} waveform decodes (libsndfile)")
        download = staging / "New Download.wav"
        sf.write(download, audio.astype("float32"), sr)
        staged = json.loads(call("GET", "/api/staging")[1])["rows"]
        check([r["name"] for r in staged] == ["New Download.wav"], "staging lists the download")
        dq = urllib.parse.quote(str(download))
        check(call("GET", f"/api/audio?path={dq}")[0] == 200, "staged file plays")

        # The route groups in their own modules (api/*_routes.py) made it in.
        status, body = call("GET", "/api/sets")
        check(status == 200 and json.loads(body)["sets"] == [], "saved sets answer (sets_routes)")
        status, body = call("GET", "/api/wishlist")
        check(
            status == 200 and json.loads(body)["items"] == [], "wishlist answers (wishlist_routes)"
        )
        status, body = call("PUT", "/api/settings/downloads", {"format": "flac", "extended": True})
        prefs = json.loads(body) if status == 200 else {}
        check(
            (prefs.get("preferred_format"), prefs.get("prefer_extended")) == ("flac", True),
            "download preferences save",
        )

    finally:
        proc.terminate()
        proc.wait(timeout=20)


if __name__ == "__main__":
    main()
