# dj-agent-test — notes for coding sessions

See README.md for the layout and commands.

## Rules

- **Python 3.12.** Build the venv with `python3.12`.
- **Test first.** Every change starts with a failing test: `./.venv/bin/pytest -q`.
- **ruff clean** (`ruff check`, `ruff format`) and `tsc` clean before committing.
- **Read-only over the user's music.** The app never writes to the library or
  staging folders; `tests/test_api.py` pins that the only non-GET routes are the
  folder and history settings and recording a play, all of which write only the
  app's own files.
- **Local history** (`dj_agent/history.py`): append-only `history.jsonl` of track
  added/removed/played events, by identity (never file paths). **Opt-in**
  (`Config.history_enabled`, default off; set in onboarding or Settings): nothing is
  recorded until the user ticks the box. It never leaves the machine; it's the
  record a future year-in-review is built from.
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

## Onboarding across versions

Settings live in `~/.dj-agent-test-app/config.json`, outside the app, so they
survive upgrades. `onboarding_completed` records the step ids a user has got past;
on launch the app shows only the steps not in it (`ONBOARDING_STEPS` in
`desktop/src/views/Onboarding.tsx`). To add a step, give it a new id and add it
there: existing users will see just that step. Never rename or reuse an id. Configs
from before this was tracked count `welcome`/`library`/`staging` as done.

## Spotify

`dj_agent/spotify.py`: PKCE sign-in (no secret; Client ID baked in, override with
`DJ_AGENT_SPOTIFY_CLIENT_ID`), tokens in `~/.dj-agent-test-app/spotify.json`
(mode 600), and the playlist calls on the **post-February-2026 Web API**:
`/me/playlists`, `/playlists/{id}/items` (track under `item`), `POST /me/playlists`,
`DELETE /me/library?uris=spotify:playlist:…` to remove a playlist, search max 10.
The app is on Spotify's **Personal tier**: the owner plus 5 allowlisted users.
The browser returns to the sidecar's `/callback`, the only route exempt from the
launch token (the single-use sign-in `state` guards it). `dj_agent/match.py`
marks tracks already in the library (strict versions; "Original Mix" = none).

## Metadata, genres, reports

- `dj_agent/metadata.py`: per-file Spotify match (exact cut, else the original
  of a remix/edit, never another cut), review store keyed by library-relative
  path, user edits (album/release date/label/genre) that survive rescans, and a
  resumable, paced background scan (`MetadataScanner`). Label comes from the
  Spotify album; Spotify no longer shares genres.
- `dj_agent/musicbrainz.py`: genres by ISRC (recording, else artist), ~1 req/s,
  identifies the app in its User-Agent, retries "busy". Genres are stored with
  the ISRC they came from.
- Problem reports: the window posts to Web3Forms (free tier is browser-only)
  after `POST /api/feedback/reserve` grants a slot (`dj_agent/feedback.py`: 1
  per 2 min, 3 per day). Settings come from `desktop/.env.production`
  (`VITE_WEB3FORMS_KEY`, optional `VITE_FEEDBACK_EMAIL`); never hard-code the
  developer's email in source.
