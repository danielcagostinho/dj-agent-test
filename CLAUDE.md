# dj-agent-test — notes for coding sessions

See README.md for the layout and commands.

## Rules

- **Python 3.12.** Build the venv with `python3.12`.
- **Test first.** Every change starts with a failing test: `./.venv/bin/pytest -q`.
- **ruff clean** (`ruff check`, `ruff format`) and `tsc` clean before committing.
- **Read-only over the user's music, with these exceptions.** The app
  never moves, renames, deletes or overwrites the user's files, except:
  **Approve** in Staging (`dj_agent/staging.py`, `POST /api/staging/approve`,
  the full app's flow): for one download the user approves, a quality check
  (`_quality_gate`: refuses unreadable or ~128 kbps), an untouched backup copy
  (`backups/`, newest 500 kept), the edited details written into its tags
  (`dj_agent/tagging.py`: artist, title with version, genre, album, year,
  cover), renamed to the convention and moved into the library (never
  overwriting). A refused file stays in Staging untouched. Staging groups
  copies of the same song (`staging.duplicate_groups`: same title and version,
  a shared credit counting the file name's artist and the version's remixer,
  best copy first); "Keep this one" approves it and trashes the other copies
  after an inline confirmation (none are trashed if the approve is refused).
  An extended cut of a track the library has in a shorter cut (the same remix
  or the original: `remixes.shorter_cuts`, `GET /api/library/shorter-cuts`)
  offers "Replace original" beside "Keep both", in Staging and Downloads:
  Replace approves it, then moves those library files to the Trash
  (`trashLibraryFile`); nothing is trashed if the approve is refused.
  Import
  (`dj_agent/importer.py`, `/api/import/*`) only **copies** files from a folder
  the user picks into a folder inside their library: never overwriting (a taken
  name gets " (2)"), only from the previewed folder, only into the library, and
  only after the user reviews it (`POST /api/import/approve`, one file at a
  time, or Approve all): the copy gets the convention's name and the checked
  details written into its tags (`importer.approve_copy`); the original is
  never touched, and a copy that can't be tagged is removed again. And "Remove" (a staging
  download, or a duplicate copy on the Duplicates tab) moves one file to the
  Trash after an inline confirmation, via the main process (`trashInside`),
  which checks it's inside the saved folder. `tests/test_api.py` pins every
  non-GET route; all others write the app's own files.
- **Frontend layout** (`desktop/src`): by feature. `app/` is the shell (App,
  Sidebar); `features/<name>/` holds one feature's pages, components, hooks and
  helpers (library, staging, wishlist, sets, soulseek, search, catalogue, account,
  tracklists, settings, player, feedback); `components/` is only what several
  features share (`ui/` primitives, icons); `lib/` is shared helpers. Calls to
  the sidecar: each feature's in `features/<name>/api.ts`, the core ones (settings,
  library and staging lists) in `lib/api.ts`, the token and request helpers in
  `lib/http.ts`. New code goes in its feature's folder. Dialogs use `components/ui/dialog.tsx`
  (backdrop, Esc, portal). Anything that floats uses the named layers in
  `tailwind.config.js` (`z-player`, `z-drag`, `z-overlay`, `z-popover`,
  `z-dialog`, `z-toast`), never raw z numbers. Status tags beside a name ("In library",
  "On wishlist", quality…) use `tagClass(tone)` from `components/ui/tag.tsx`. A feature's hooks go in their own
  `use*.ts` file beside it. Timers that repeat a check use `lib/usePolling.ts`;
  remembered UI choices use `lib/useStoredState.ts`.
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
- **Sidecar layout** (`api/`): `server.py` is the app (security, settings,
  library, staging, quality, import, catalogue, account, metadata) and includes the route
  groups `sets_routes.py`, `wishlist_routes.py` and `soulseek_routes.py`. What
  several groups use (the wishlist and sets stores, the Deezer
  clients and their cache, the library index) is in `shared.py`; route modules
  never import the server. Tests patch the module that owns a thing; route
  modules read the config through `server.load_config` (tests/conftest.py).
- **Wishlist arrivals** (`WishlistStore.check`): on every wishlist read the
  sidecar matches wishes against staging + library filenames (strict versions,
  library copy preferred). A match is the wish's `arrival`; the window announces
  each once per launch (notification + Wishlist badge) and the user reviews it:
  confirm sets `got_at`, reject adds the path to `rejected` so it never matches
  that wish again. A file moving staging → library is followed, not re-announced.
  A wish the user downloaded from its own Soulseek button (a `download` on its
  `soulseek_found` entry) is confirmed on arrival, with no review or notification.
- **Pasted tracklists** (`dj_agent/tracklist.py`): one track per line; numbering,
  timestamps, `w/`, `[LABEL]` dropped; a 1001Tracklists copy's first line is the
  set's name and its short link is found. `n` is the set's own number (a `w/`
  track shares it); IDs (`ID - ID`, `(ID Remix)`) are never de-duplicated. The
  window matches lines one by one (`/api/wishlist/tracklist/match`, `lookup()`),
  two at a time; long catalogue waits come back as 429s. IDs are kept as
  `kind: "id"` wishes only with an http(s) tracklist link to check back on.
- **Filename convention:** `Artist - Title (Version).ext`. A trailing parenthetical
  is a version only if it reads like one (mix/remix/edit/extended/vip/dub/…);
  other parens stay in the title. `feat.` credits are stripped, bracketed or
  bare at the end of a title ("Title feat. X"). A catalogue-style
  dash ending that reads like a version ("Title - X Remix (X Extended Remix)") is
  the version. For "do I have it?" (`LibraryIndex`), owning an extended cut
  covers the shorter one (Extended Mix → original, "X Extended Remix" → "X
  Remix"), not the reverse; and a line with no version credited to a
remixer ("PAJANE - Alors On Danse", as tracklists write it) is their remix of
that title, unless they're also the track's own artist. Elsewhere versions
stay strict.

- **BPM and key** (Library columns): from the file's tags first (`tags.read_bpm_key`;
  keys in any notation become Camelot, `dj_agent/keys.py`), else estimated from
  the audio (`dj_agent/analysis.py`, numpy only: no librosa/essentia, so builds
  stay small and Windows works), in the background one file at a time, kept in
  the app's `analysis.json` by path + mtime; rows list estimates in `estimated`
  and the window marks them (~, dashed key chip). Measured on 155 tagged tracks:
  BPM 96% within 1; key 65% exact, ~75% same or a mixable neighbour. Never
  written into the user's files.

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
`desktop/src/features/settings/Onboarding.tsx`). To add a step, give it a new id and add it
there: existing users will see just that step. Never rename or reuse an id. Configs
from before this was tracked count `welcome`/`library`/`staging` as done.

## Spotify: removed

The app no longer uses Spotify (Dec 2026): no sign-in, playlists, Spotify
search or "Make Spotify playlist", and the Worker has no Spotify routes or
secret. Older wishes keep their `spotify:track:` uris and links. Someone who
connected Spotify in an older version still has `spotify.json`: Settings →
Account offers Disconnect (`POST /api/spotify/forget` deletes it;
`GET /api/spotify/leftover` says whether it's there) and links to Spotify's
Manage apps page, since only Spotify can take away the app's access. Library
metadata and wishlist entries still call their catalogue match `"spotify"`
(a field name; the data is Deezer's).

## Metadata, genres, reports

- `dj_agent/metadata.py`: per-file catalogue (Deezer) match (exact cut, else the original
  of a remix/edit, never another cut), review store keyed by library-relative
  path, user edits (album/release date/label/genre) that survive rescans, and a
  resumable, paced background scan (`MetadataScanner`). Label comes from the
  catalogue's album; genres from MusicBrainz.
- `dj_agent/musicbrainz.py`: genres by ISRC (recording, else artist), ~1 req/s,
  identifies the app in its User-Agent, retries "busy". Genres are stored with
  the ISRC they came from.
- Problem reports: Settings → Account → Report a problem (signed-in testers):
  `POST /api/report` sends the note and, if ticked, the ends of
  `logs/sidecar.log` and `slskd/slskd.log` (`account.collect_logs`) to the
  Worker, filed under the tester (see the Worker section). Never hard-code the
  developer's email in source.

## Saved sets

`dj_agent/sets.py` (routes: `api/sets_routes.py`; the stores routes share are in `api/shared.py`): YouTube/SoundCloud mixes in `sets.json` (title, artwork and
the site's own embeddable player from its public oEmbed; tracklist, favourite,
resume position). A set keeps every tracklist found for it, by source
(`tracklist_sources`), and shows one (`tracklist_source`): "1001" (a
1001Tracklists import), "chapters" (a YouTube description's timestamped lines,
via the Worker's `/yt/video/{id}`), "description" (all its track lines; a
SoundCloud set's from its oEmbed description), "comment" (the top YouTube
comment's, only when there are no chapters) and "custom" (the user's own).
Editing any of them saves it as "custom" and leaves the original to switch back
to. Looking on the page again (`POST /api/sets/{id}/sources`) replaces only the
page's sources and never changes the user's choice. Sets saved before sources
name their one tracklist by its old source and look on the page once.
Tracklists are re-read from their saved text on every read.
Apple Music DJ-mix albums (`dj_agent/apple.py`, platform "apple", key the
album id) are sets too: the album's public page lists its tracks in order
(schema.org JSON, no artists) and Apple's public lookup gives each song's
artists and length (the lookup alone doesn't list a DJ mix's tracks); the
tracklist is those, timed by adding up the lengths, stored as the "chapters"
source and shown as "Apple Music". Apple's player can't be driven from the app,
so these sets have no embed: the set's page links to Apple Music instead.
Tracklists saved from 1001Tracklists (platform "1001", key the tracklist id,
`sets.tracklist_link`) are sets with no player at all: the sidebar's
**Tracklists** page is the 1001Tracklists panel with "Save tracklist", which
copies the site's own export and `POST /api/sets/from-1001` saves it (title
from its first line, source "1001"; importing again updates it), then opens
the set page, where it's compared with the library like any set. Never made
from a pasted link (that would fetch their page), never looked on again, and
never shared with other testers, even edited.
YouTube search (`/api/sets/search` → Worker `/yt/search`) costs 100 of YouTube's
10,000 units a day: cached a day at the edge and on disk, 5/min per IP.

Organising: the list groups by event, artist or year read from the title
(`desktop/src/features/sets/setGroups.ts`, tested on real titles) and sorts by added,
played (`played_at`, saved with the position) or title; choices kept in
localStorage. "Continue listening" is sets a minute or more in (the player resets
a finished set to 0). Crates are the user's own collections (`sets.json`
`crates`, a set's `crates` ids; `/api/sets/crates`, `PUT /api/sets/{id}/crates`);
deleting a crate never deletes its sets.

In the window, `SetPlayer` is one app-level `<iframe>` moved with CSS (never
re-mounted): docked over the Sets page's slot, else in a full-width bar driven
by the players' postMessage APIs. ← / → move the set 5s from anywhere in the app
(`features/sets/arrowSeek.ts`), except while typing, on a slider or in a menu. The CSP allows only those two players
(`frame-src`); YouTube's embed needs a Referer, which `main.cjs` adds on
youtube-nocookie.com requests only.

## Rekordbox

`dj_agent/rekordbox.py`: the user's exported collection XML (Rekordbox: File →
Export Collection in xml format), chosen in Settings → Rekordbox
(`Config.rekordbox_xml`, `PUT /api/settings/rekordbox`, checked first). Read
only, and only that export: never open Rekordbox's `master.db` (encrypted; the
key isn't Pioneer's to share, and it's the user's live gig database). Each
library row gets `rekordbox`: "in" (same path; any case, either Unicode form),
"moved" (same artist/title/version from the file name, another path: Rekordbox
shows it missing) or "out". The Library counts and filters "Not in Rekordbox".
`GET /api/rekordbox` adds the export's date, track count and tracks whose files
are gone. The export is re-read when its file changes, and its time is part of
the library's change fingerprint, so a new export reloads the Library.

Going the other way, the app writes playlists for Rekordbox to import, in its
own file (`~/.dj-agent-test-app/rekordbox-import.xml`, `build_import_xml`, the
same XML format): "Not in Rekordbox" (needs the export) and each saved set the
user sent (`Config.rekordbox_sets`; a set's tracklist ⋯ menu → Send to
Rekordbox), its owned tracks in order. A crate can be sent too (`Config.rekordbox_crates`,
`PUT /api/rekordbox/crates/{id}`, the crate bar's Send to Rekordbox): a
folder named after it (`build_import_xml`'s `layout`) holding "<crate> (all
tracks)" (its sets' owned tracks, oldest set first, each once, no
placeholders) and each of its sets' playlists, which then aren't loose at the
top too. Written only on request
(`POST /api/rekordbox/import`: Settings → Rekordbox, or Library → Send to
Rekordbox; `PUT /api/rekordbox/sets/{id}`). The user points Rekordbox at it once
(Preferences → Advanced → Database → rekordbox xml → Imported Library) and drags
playlists in from the "rekordbox xml" tree. No keys in it: the library's are
Camelot, Rekordbox's musical; it analyses them on import. With "Include tracks I don't have
yet, and IDs" (`Config.rekordbox_missing`, `PUT /api/settings/rekordbox/missing`),
a sent set keeps every line in order: each gap is one of two shared
placeholders, repeated where it falls (`sets_routes.GAP`, "[Missing] Not
downloaded yet", red, each missing track once; `UNKNOWN`, "[ID] …", purple,
each ID line), so Rekordbox's collection gets two entries, not one per gap.
They're one-second silent WAVs the app makes in
`~/.dj-agent-test-app/rekordbox-missing/` (Rekordbox refuses to import a
track whose file isn't there) and removes once no playlist uses them.
`GET /api/rekordbox` leaves that folder out of the export's gone files.

Cue points (`dj_agent/cues.py`, "Add cue points to tracks new to Rekordbox",
`Config.rekordbox_cues`, `PUT /api/settings/rekordbox/cues`, off by default):
the app finds a beat grid and the track's sections from the low end (start,
groove = bass in, each drop after a 4+ bar breakdown and a build-up N bars
before it (not before its breakdown), outro = where the last section thins to
its groove, melody gone and bass still in, to mix out; read in 4-bar blocks, a block "in"
when 3 of its bars are) and writes them as hot cues A–H in time order, each
kind on/off with a colour the user picks. Every drop is placed: drops take the
pads first, then start, groove, outro, build-ups; the rest become memory cues.
Acapellas (by name, `is_acapella`) get none. Learned by testing in
Rekordbox 7.3: it only takes XML cues for a track **not yet in its
collection**, and only when the TRACK has Kind, TotalTime and AverageBpm (a
beat grid isn't needed); a track already in the collection is never updated.
So only tracks the export says are "out" (or all, without an export) are
analysed: in the background (`cue_scanner`, the app's `cues.json` by path +
mtime), the import file written again when done. Timing is calibrated against
the user's own Rekordbox grids (`offset`): BPM 78/80, beat within 20 ms on
most; MP3s with a LAME/Xing gapless header sit ~43/26 ms later in Rekordbox
than in libsndfile's decode. Bars count from the music's first beat, as
Rekordbox's grids mostly do.

## 1001Tracklists panel

`main.cjs` shows 1001tracklists.com in a `WebContentsView` laid over the
window's panel (`TracklistsPanel.tsx`), session `persist:1001tracklists`:
sandboxed, no preload, no permissions but clipboard writes, common ad networks
blocked, and navigation/pop-ups outside 1001tracklists.com and 1001.tl are
blocked (never sent to the browser). The app reads only (a) which header icon
is shown, for signed in/out, and (b) the site's own export text, when the user
clicks Copy/Import. Never scrape pages or search the site in the background:
its terms forbid it. Searches are sent as its form's POST.

## Feature flags and Soulseek

`Config.features` holds feature flags (`FEATURES` in `dj_agent/config.py`; off by
default), turned on in Settings → Experimental (`PUT /api/settings/features`).
The window reads them with `useFeatures()`. A flagged feature's routes answer
404 while it's off.

`soulseek`: the app runs its own slskd (`dj_agent/slskd_runtime.py`) (routes: `api/soulseek_routes.py`, an `APIRouter` the server includes), so users
never set up Soulseek. The bundled build comes from slskd's official release,
pinned by version and sha256 (`desktop/scripts/fetch-slskd.mjs`, run before
`npm run package`, macOS and Windows; `desktop/vendor/` is git-ignored). slskd is
AGPL-3.0: ship it unmodified with its LICENSE, talk to it only over HTTP. The
sidecar starts it with the user's Soulseek sign-in (Settings, `slskd.json`, mode
600, passed by environment, never argv), on 127.0.0.1, a free port, fresh API
key and web login each launch; downloads to Staging; shares nothing unless the
user ticks sharing. It stops with the sidecar (Windows: `taskkill /T` on the
tree); a pid file clears a copy left by a crash, and any other process running the app's
own slskd executable is stopped before a start (`_copies`; a failed launch used to
overwrite the pid file and orphan the old copy). slskd runs with `SLSKD_APP_DIR`
(the app's `slskd/` folder) and `SLSKD_INSTANCE_NAME=dj-agent-test`: slskd's
defaults are shared with any slskd the user runs, and two instances with one name
refuse to start ("An instance of slskd is already running"). Settings says when
Soulseek turns down the name and password (`INVALIDPASS` in this launch's log,
`login_rejected`). The window's Soulseek page is
slskd's own web app in a `WebContentsView` (`open-soulseek`), signed in by the
main process with a token from `/api/soulseek/web`, kept on slskd's address. A
wishlist row's Soulseek button starts the search and opens it there.

Downloads arrive as just the file by default: slskd saves into the app's inbox
(`slskd/downloads`) and the sidecar moves each finished music file into the
target folder (Staging, or one the user picks), never overwriting (" (2)").
"Keep the sharer's folders" points slskd straight at the target instead.
Downloads started in the app (wishlist, a set's tracklist) are followed in
`downloads.json`, and so are ones started on the Soulseek page (`TabDownloads`:
the collector adds any slskd download it didn't start, except what slskd
already listed at launch, its track read from the file name) (`dj_agent/downloads.py`, `GET /api/soulseek/transfers`):
slskd's progress, then the Staging file the collector moved it to (matched by
file name, oldest download first), then the library file once Staging's
Approve moves it. The window's Downloads panel (sidebar) shows each: progress,
then listen, quality, the name and tags it'll get, Add to library or Remove.
A download still waiting after 3 minutes, or with no new bytes for 90s, is
`stuck` (`ProgressWatch`, in memory): the panel offers Cancel
(`POST /api/soulseek/transfers/{id}/cancel`, cancelled in slskd) or Find another,
whose first download is sent with `replaces` and cancels the stuck one.
Files the collector moves in are logged (`ArrivalLog`, `soulseek_arrivals.json`;
earlier ones backfilled from slskd's finished transfers at start), and Staging
rows show "Soulseek · 2h ago"; the log is part of Staging's change fingerprint.
Watching (`dj_agent/soulseek_watch.py`): only wishes the user marks Watch, one
search every 3 minutes, each wish at most once a day, searches removed from
slskd afterwards; same cut, same artist, lossless or MP3 320. A find keeps its
first date (`found_at`), which the window announces once (`useSoulseekFinds`).
When the user downloads a result that wasn't recognised as the wish (an "other
result"), its parsed name is learnt as an alias for that wish
(`FoundStore.aliases`): later searches and the daily check count it as the track.
Each wish's matches are remembered (`remember_results`, newest 20) and come back
in later searches as "Seen earlier" (`with_earlier`), since peers come and go and
slow ones miss the quick search. Non-audio files are left out of results.

Ranking (`rank_results`): the track first (its Extended Mix first, if the user
prefers those), in the preferred format (any lossless, FLAC, WAV, AIFF or MP3
320), then other good formats, a free slot, the faster peer. Both choices are
`Config.preferred_format` / `prefer_extended` (`PUT /api/settings/downloads`),
set in onboarding's "downloads" step and in Settings, so not behind the flag.
The search dialog recommends the top match. Searches are kept an hour in memory
by their words (`SearchCache`, `GET /api/soulseek/cached`), re-ranked on read:
reopening a track shows them, with "Search again".
Searching: slskd only gives a search's files once it has finished (15s+), so
the window's "Find on Soulseek" (`SoulseekSearch.tsx`) shows live counts and
stops it after ~4s (`/api/soulseek/search/{id}/finish`), the track first
(`ranked_results`), then automatically runs a full-length search (15s; slskd
refuses two searches for the same words at once) and merges its results in. Search words are the first
artist, title and the version's distinctive words (`search_text`): Soulseek
needs every word in the file name. Never remove a running search from slskd
(stop it first: `delete_search` does). "Download set" (a set's page, `SetDownload.tsx`) asks the sidecar
for the best file for each track not yet got (not IDs, owned, in Staging or
downloading; each song once): `dj_agent/soulseek_batch.py`, `POST
/api/soulseek/set-search`, read by id, `DELETE` stops it. Two searches at a
time, each stopped after ~8s and removed, started at most one every 6s across
all such searches (`PACER`: Soulseek's server cut the account off after ~140
searches in 9 minutes), and waiting (`paused`) while slskd isn't logged in, up
to 15 minutes; slskd's "429 Too Many Requests" is
waited out; a track searched in the last hour reuses `SearchCache`, and every
search goes into it. Every found track is ticked; "Change" opens the one-track
search in pick mode (`onPick`: "Use this"), which shows the cached results.
Nothing downloads until "Download N tracks", one `/api/soulseek/download` each.
An acapella nobody has (no result is the track) falls back to its original,
the acapella words taken off (`soulseek.without_acapella`, mirrored in
`features/soulseek/acapella.ts`): the one-track search says so above its
results, Download set marks the pick "Original" (`instead`), and the original
is downloaded under its own name without the wish's uri (it isn't the wish).
Not when the original is already in the library or Staging (`have`): the row
says "Have the original" and nothing is searched or downloaded.
Blocked users (`slskd.json` `blocked`, lowercased; `PUT /api/soulseek/blocked`,
from a search result's Ban button, a failed or stuck download's "Block user",
or Settings): `drop_blocked` leaves their files out of every search, the
kept searches, Download set and the daily check. Sharing: `PUT /api/soulseek/share`;
many peers refuse people who share nothing, so the app offers to share until
the user does. Settings → Soulseek's **Show log** reveals `slskd/slskd.log` in
Finder / File Explorer (main.cjs `show-log`: only the app's two logs, by name,
never a path from the window).

## Deezer: the catalogue

Every track lookup (search, artist and release pages, tracklist matching, the
metadata scan, Import) goes to Deezer's public API (`dj_agent/deezer.py`,
`server.catalogue`, routes `/api/catalogue/*`), asked from each user's own computer: no key, no shared
quota (about 50 requests / 5 s per user; its "quota" error is waited out).
Answers use the app's track/release dicts with
`uri: "deezer:track:<id>"`, Deezer links and `source: "deezer"`, cached on disk
(`CatalogueCache`, `server.catalogue_cache`). Why not Spotify: its Personal tier caps an app at 5 users and one shared
quota, and its Business tier needs a registered business (Dec 2026). The window
labels links by service (`ServiceIcon`, `serviceOf(uri)`); wishes take
`deezer:track:` and (older) `spotify:track:` uris (`_is_catalogue_track`); main.cjs
(`open-link`) opens only well-formed Spotify and Deezer links. Wishes match a track by title, version and
any shared credited artist.

The Search page (Deezer: tracks, artists, releases) is always in the nav;
its tracks show "In library" from `LibraryIndex` (`_with_owned`). Deezer covers: main.cjs redirects the window's dzcdn.net image
requests to the sidecar (`/api/cover`, `dj_agent/covers.py`: two at a time,
refusals retried, kept on disk), since Deezer's image server refuses VPN and
datacenter addresses. Known covers (wishlist, metadata matches) are saved ahead
in the background (`prefetch`, at launch and every 30 min, stopping at the
first refusal), so they still show on a VPN.
Never dress requests up as Deezer's own site to get round a refusal.

## The proxy, tester accounts and reports (worker/)

`worker/` is a Cloudflare Worker (named `dj-agent-test-spotify` from its
Spotify days; renaming changes the address older versions use) holding the
YouTube key (a Cloudflare secret): `/yt/video`, `/yt/comments`, `/yt/search`.
Rate limits: 60/min per tester (else per address), 300/min overall; edge cache
a day; YouTube search 5/min and pauses when the allowance runs out. Requests
need `X-DJ-Agent-Client` and a non-default User-Agent (Cloudflare blocks
Python's). Tests: `npm --prefix worker test`. Deploy:
`npx --prefix worker wrangler deploy`.

Tester accounts (D1 `dj-agent-testers`, `worker/schema.sql`): the developer
makes them with `node worker/scripts/testers.mjs add <name>` (prints the
password once; PBKDF2-hashed). `POST /auth/login` returns an HMAC token
(`SESSION_SECRET`) carrying the password generation, so a reset or disable
ends it. The app (`dj_agent/account.py`) keeps the token in `account.json`
(mode 600, never the password) and sends it on every proxy request; signing in
is required (onboarding step, asked again at launch when signed out; a 401
"LOGIN" from the Worker drops the token). `REQUIRE_LOGIN = "true"` in
wrangler.toml makes the Worker refuse unsigned requests: turn it on once
testers run a version that signs in. Usage is counted per tester, day and kind
(`usage`), last seen and app version kept; reports (`POST /report`, 20/day,
logs ≤ 400k chars kept from the end) in `reports`. Read them with
`testers.mjs list | usage | reports | report <id>`.
Forced updates: `MIN_VERSION` in wrangler.toml is the oldest app answered
(426 "UPGRADE" below it; clients before 0.8 send "dj-agent-test/0.4", a dev
run "…/dev" is never refused). From 0.8.1 the Electron side asks `GET /version`
on launch and every 15 min (packaged or `DJ_UPDATE_CHECK=1`) and the renderer
shows only `app/UpdateRequired.tsx` (Windows downloads the update at once).
Raise it only after the new release is published.
Shared tracklists (`dj_agent/shared_tracklists.py`, Worker `tracklists` table):
a tester's custom edit or a linked row is PUT automatically in the background
(`_share` in sets_routes: the shown tracklist + links for its rows; never a
1001Tracklists import); opening a saved set POSTs `/api/sets/{id}/shared`,
which offers other testers' versions (not their names) as sources "shared",
"shared-2"… (newest first), quietly doing nothing offline. Row links
(`PUT /api/sets/{id}/links`) are keyed by `row_key` (names, plus the moment
for IDs); a linked row shows the Deezer track's names and isn't an ID; the
user's own links win over a shared version's. Automatic links: opening a saved
set POSTs `/api/sets/{id}/auto-link` (`auto_links`: the Worker's global
`matches` cache by row_key first — `POST /matches/lookup` — the rest looked up
on Deezer with `metadata.lookup`, exact cuts only, saved back with
`POST /matches`; never IDs). Stored per set as `auto_links` (None = nothing
exact), shown with `link_auto`, lowest priority, never shared as the tester's
own. A tester's hand links go into `matches` as "tester" and beat "auto".

In the sidecar, `catalogue.PROXY_BASE` is the Worker (override with
`DJ_AGENT_PROXY`). `dj_agent/catalogue_cache.py` keeps catalogue answers on
disk.

## Updates

The sidecar's `/api/update` (`dj_agent/updates.py`) tells the window a newer
release is out (link in the sidebar). On Windows the main process also
downloads it (`electron/updates.cjs`: latest release's `.exe`, kept only if it
matches the release's `SHA256SUMS.txt`), and "Restart to update" runs the NSIS
installer with `--updated /S --force-run`, then quits. The installer is named
`dj-agent-test-Setup-<version>.exe` (no spaces, so GitHub keeps the name the
checksums use). macOS only links: replacing an unsigned app in place would need
a Developer ID. Try it in dev with `DJ_UPDATE_CHECK=1`.

Releases live in the public repo `danielcagostinho/dj-agent-releases` (no code,
just releases and the tester README), so this code repo can be private. Both
update checks, the tester links and the user agents name that repo. The build
workflow still makes the release here; `packaging/publish.sh <version>` (after
pushing the tag) waits for it and copies it there with your own gh login.

## Buying tracks

Behind the `stores` flag (Settings → Experimental, off by default), wishlist
rows and a set's tracks (ones you don't own) have a Buy menu
(`desktop/src/features/stores/`): Beatport is a plain search link built in
the window; iTunes asks the sidecar (`GET /api/stores/itunes`,
`dj_agent/stores.py`), which looks the track up with Apple's public search
(store country from the system locale) and opens its page in the Music app's
iTunes Store (`&app=itunes`), else Apple's search. Only on a click; only the
artist, title and version leave the app. Nothing is bought in the app.
