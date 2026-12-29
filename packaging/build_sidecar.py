"""Freeze the Python sidecar (api.server + the dj_agent core) with PyInstaller.

Output: packaging/dist/dj-agent-api/ — a self-contained folder the Electron build
copies into the app's resources (see desktop/package.json "build.extraResources").
Run from the repo root with the venv that has requirements-dev.txt installed:

    python packaging/build_sidecar.py

Builds for the platform it runs on (macOS → macOS, Windows → Windows).
"""

from __future__ import annotations

import sys
from pathlib import Path

import PyInstaller.__main__

ROOT = Path(__file__).resolve().parent.parent
HERE = ROOT / "packaging"


def main() -> None:
    args = [
        str(HERE / "sidecar_entry.py"),
        "--name=dj-agent-api",
        "--onedir",
        "--noconfirm",
        "--clean",
        # Console build on purpose: Electron spawns it hidden (windowsHide), and a
        # windowed build has no stdout, which breaks uvicorn's logging.
        "--console",
        f"--distpath={HERE / 'dist'}",
        f"--workpath={HERE / 'build'}",
        f"--specpath={HERE / 'build'}",
        f"--paths={ROOT}",
        "--collect-submodules=uvicorn",  # protocol/loop impls are imported by name
        "--collect-submodules=api",
        "--collect-submodules=dj_agent",
        "--collect-submodules=truststore",  # its Windows/macOS halves load by platform
        # Dev-only / unused heavyweights that would otherwise get pulled in.
        "--exclude-module=tkinter",
        "--exclude-module=pytest",
        "--exclude-module=IPython",
    ]
    PyInstaller.__main__.run(args)


if __name__ == "__main__":
    sys.exit(main())
