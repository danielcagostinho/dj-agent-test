# dj-agent-test

A desktop app for browsing and playing your DJ library. Point it at your music
folder and the folder you download new tracks to; it lists both, parses
`Artist - Title (Version)` from the filenames, shows embedded album art, and plays
any track with a frequency-coloured waveform.

**Testers:** start with [TESTING.md](TESTING.md). It covers download, install and how to report bugs.

It only reads your files — nothing is renamed, retagged, moved or deleted. It
writes only its own files, in `~/.dj-agent-test-app/`: settings, caches, and, if
the user opts in during setup, a local history of tracks added and played
(`history.jsonl`) that never leaves the machine.

Optionally, it connects to **Spotify** (sign-in in the browser, PKCE, no client
secret) to show the user's playlists, mark tracks already in the library, and
add or remove tracks and playlists; and it looks library tracks up on Spotify
and **MusicBrainz** (by ISRC, for genre) to suggest metadata the user reviews.
Metadata is stored only in the app's own `metadata.json`, never in the files.

Network access, all user-initiated: Spotify, MusicBrainz, **Web3Forms** when a
tester sends a problem report (throttled by the sidecar), and the project's own
**search proxy** (`worker/`, a Cloudflare Worker) when the user searches Spotify
without connecting their account. The proxy forwards only public catalogue
lookups (search, artists, releases), is rate-limited per IP and overall, caches
answers, and stores nothing about anyone. Catalogue answers are also cached on
disk in `~/.dj-agent-test-app/spotify_cache.sqlite`; personal data never is. The Spotify token is
stored in `~/.dj-agent-test-app/spotify.json`, readable only by the user.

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
