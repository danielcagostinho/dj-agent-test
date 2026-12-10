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
- **Folder changes:** Library and Staging reload by themselves when tracks are
  added, removed or renamed. The window polls `GET /api/folders/changes` every 3s
  while visible (and on focus); it returns `folder_fingerprint()` per folder, a
  hash of audio file names/sizes/mtimes (stats only, ~75 ms for 20k files).
  Polling rather than OS watchers so external and network drives work too.
  Tracks that arrive while the app is open get a NEW tag (`desktop/src/lib/arrivals.ts`,
  in memory only): until a metadata scan has looked at them (Library) or the app
  restarts; the Library lists them first when no column sort is set. Desktop unit
  tests: `npm --prefix desktop test` (`node --test`, plain-TS modules only).
- **Wishlist arrivals** (`WishlistStore.check`): on every wishlist read the
  sidecar matches wishes against staging + library filenames (strict versions,
  library copy preferred). A match is the wish's `arrival`; the window announces
  each once per launch (notification + Wishlist badge) and the user reviews it:
  confirm sets `got_at`, reject adds the path to `rejected` so it never matches
  that wish again. A file moving staging → library is followed, not re-announced.
- **Pasted tracklists** (`dj_agent/tracklist.py`): one track per line; numbering,
  timestamps, `w/`, `[LABEL]` dropped; a 1001Tracklists copy's first line is the
  set's name and its short link is found. `n` is the set's own number (a `w/`
  track shares it); IDs (`ID - ID`, `(ID Remix)`) are never de-duplicated. The
  window matches lines one by one (`/api/wishlist/tracklist/match`, `lookup()`),
  two at a time; long Spotify waits come back as 429s. IDs are kept as
  `kind: "id"` wishes only with an http(s) tracklist link to check back on.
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
Users can hide playlists from the app (`Config.hidden_playlists`,
`PUT /api/settings/hidden-playlists`): the app's own setting, never a Spotify
change. Anything that removes from Spotify (a playlist, a track from a playlist)
asks for confirmation first.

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

## Saved sets

`dj_agent/sets.py`: YouTube/SoundCloud mixes in `sets.json` (title, artwork and
the site's own embeddable player from its public oEmbed; tracklist, favourite,
resume position). A YouTube set's tracklist comes from its chapters (the
description, via the Worker's `/yt/video/{id}`), a SoundCloud set's from its
oEmbed description; tracklists are re-read from their saved text on every read.
YouTube search (`/api/sets/search` → Worker `/yt/search`) costs 100 of YouTube's
10,000 units a day: cached a day at the edge and on disk, 5/min per IP.

In the window, `SetPlayer` is one app-level `<iframe>` moved with CSS (never
re-mounted): docked over the Sets page's slot, else in a full-width bar driven
by the players' postMessage APIs. The CSP allows only those two players
(`frame-src`); YouTube's embed needs a Referer, which `main.cjs` adds on
youtube-nocookie.com requests only.

## 1001Tracklists panel

`main.cjs` shows 1001tracklists.com in a `WebContentsView` laid over the
window's panel (`TracklistsPanel.tsx`), session `persist:1001tracklists`:
sandboxed, no preload, no permissions but clipboard writes, common ad networks
blocked, and navigation/pop-ups outside 1001tracklists.com and 1001.tl are
blocked (never sent to the browser). The app reads only (a) which header icon
is shown, for signed in/out, and (b) the site's own export text, when the user
clicks Copy/Import. Never scrape pages or search the site in the background:
its terms forbid it. Searches are sent as its form's POST.

## 1001Tracklists panel

`main.cjs` shows 1001tracklists.com in a `WebContentsView` laid over the
window's panel (`TracklistsPanel.tsx`), session `persist:1001tracklists`:
sandboxed, no preload, no permissions but clipboard writes, common ad networks
blocked, and navigation/pop-ups outside 1001tracklists.com and 1001.tl are
blocked (never sent to the browser). The app reads only (a) which header icon
is shown, for signed in/out, and (b) the site's own export text, when the user
clicks Copy/Import. Never scrape pages or search the site in the background:
its terms forbid it. Searches are sent as its form's POST.

## Search without connecting (worker/)

`worker/` is a Cloudflare Worker (`dj-agent-test-spotify`) that holds the
Spotify **client secret** (a Cloudflare secret; never in the repo or app) and
forwards only public catalogue GETs (`/v1/search`, `/v1/artists/{id}`,
`/v1/artists/{id}/albums`, `/v1/albums/{id}`) with an app-only token. Rate limits:
60/min per IP, 300/min overall; edge cache 10 min to 1 day; pauses on
QUOTA_EXCEEDED. Requests need `X-DJ-Agent-Client` and a non-default User-Agent
(Cloudflare blocks Python's). Tests: `npm --prefix worker test`. Deploy:
`npx --prefix worker wrangler deploy` (logged in with Workers-only scopes).

In the sidecar, `public_client()` uses the user's own sign-in if connected, else
the proxy (`spotify.PROXY_URL`, override with `DJ_AGENT_SPOTIFY_PROXY`). Only
catalogue routes use it; playlists and the metadata scan need a connection.
`dj_agent/spotify_cache.py` keeps catalogue answers on disk (search 1h, artist
releases 6h, artists/releases 1 day). Every Spotify request spends the developer
account's shared quota: artist pages load one page of releases ("Show all" for
the rest), and new features should cache before they call. Through the proxy an
artist page is one request: `/dj/artist/{id}` bundles the artist, first releases
and the Popular searches, cached at the edge for a day (partial answers, e.g.
releases rate-limited, are `no-store`, which the app's disk cache honours).
