# dj-agent-test

A desktop app for browsing and playing your DJ library. Point it at your music
folder and the folder you download new tracks to; it lists both, parses
`Artist - Title (Version)` from the filenames, shows embedded album art, and plays
any track with a frequency-coloured waveform.

**Testers:** start with [TESTING.md](TESTING.md). It covers download, install and how to report bugs.

It only reads your files — nothing is renamed, retagged, moved or deleted. The
one thing it writes is its own settings, in `~/.dj-agent-test-app/`.

## How it works

- **`desktop/`** — Electron + React (Vite, Tailwind). The window talks only to
  the local sidecar below.
- **`api/`** — a FastAPI sidecar the app starts on a random loopback port. It
  answers only `Host: 127.0.0.1`/`localhost`, requires a secret generated per
  launch, and serves files only from the two configured folders.
- **`dj_agent/`** — the Python core: config, the folder scan + filename parser,
  tag reading.
- **`packaging/`** — freezes the sidecar with PyInstaller, smoke-tests it, and cuts
  releases.

## Develop

Needs Python 3.12 and Node 20.

```bash
python3.12 -m venv .venv
./.venv/bin/pip install -r requirements-dev.txt
npm --prefix desktop install

npm --prefix desktop run dev     # the app, with the sidecar from .venv
./.venv/bin/pytest -q            # tests
./.venv/bin/ruff check && ./.venv/bin/ruff format --check
npx --prefix desktop tsc --noEmit -p desktop
```

## Build

```bash
./.venv/bin/python packaging/build_sidecar.py   # → packaging/dist/dj-agent-api
./.venv/bin/python packaging/smoke_sidecar.py   # end-to-end check of that build
npm --prefix desktop run package                # → desktop/release (dmg / exe)
```

`packaging/release.sh 0.2.0` runs the checks, bumps the version, and tags
`desktop-v0.2.0`; pushing the tag builds unsigned macOS and Windows installers in
GitHub Actions, with a `SHA256SUMS.txt` alongside.

## License

[MIT](LICENSE)
