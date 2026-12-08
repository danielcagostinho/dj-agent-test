# dj-agent-test — notes for coding sessions

See README.md for the layout and commands.

## Rules

- **Python 3.12.** Build the venv with `python3.12`.
- **Test first.** Every change starts with a failing test: `./.venv/bin/pytest -q`.
- **ruff clean** (`ruff check`, `ruff format`) and `tsc` clean before committing.
- **Read-only over the user's music.** The app never writes to the library or
  staging folders; `tests/test_api.py` pins that the only non-GET route is the
  folder setting.
- **Filename convention:** `Artist - Title (Version).ext`. A trailing parenthetical
  is a version only if it reads like one (mix/remix/edit/extended/vip/dub/…);
  other parens stay in the title. `feat.` credits are stripped.

## Sidecar security

The local API must stay unreachable to anything but the app's own window: it
answers only `Host: 127.0.0.1/localhost` (DNS rebinding), requires the per-launch
`DJ_AGENT_API_TOKEN` (header `X-DJ-Agent-Token`, or `?token=` on `<audio>`/`<img>`
URLs — use the `api.*Url()` helpers), serves no `/docs`, and only serves files
inside the configured folders. The packaged app picks a free port each launch.
The window may not navigate off the app, IPC answers only the app's own frame,
and the build ships a CSP.
