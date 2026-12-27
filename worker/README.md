# dj-agent-test proxy

A Cloudflare Worker the desktop app talks to for:

- **YouTube lookups:** a video's description (a saved set's chapters), its top
  comments (tracklists are often posted there) and video search (finding sets to
  save). The YouTube Data API key is a Cloudflare secret; it's never in the app.
  Answers are cached at the edge, and searching pauses when YouTube says the
  day's allowance is used up.
- **Tester accounts:** testers sign in once with an account you make
  (`scripts/testers.mjs`); the app sends the token with every request. With
  `REQUIRE_LOGIN = "true"` nothing is answered without one.
- **Usage and reports:** requests are counted per tester, day and kind (not what
  they searched), and testers can send problem reports with the app's logs.

- **Shared tracklists:** testers' tracklist edits and the rows they linked to
  a Deezer track (`PUT/GET /tracklists/youtube/<id>` or
  `/tracklists/soundcloud/<user>/<track>`), one per tester per set, shown to
  other testers without names. Needs the `tracklists` table from schema.sql.
- **Shared matches:** tracklist rows matched to a Deezer track, kept for every
  tester (`POST /matches/lookup`, `POST /matches`), so each track is looked up
  once. A tester's own links win over the app's automatic ones. Needs the
  `matches` table from schema.sql.
- **Forced updates:** `MIN_VERSION` in `wrangler.toml` ("0.8.1") is the oldest
  app version answered. Older apps get 426 for everything (so before 0.8.1 the
  YouTube parts and sign-in stop working); 0.8.1 and newer ask `GET /version` on
  launch and every 15 minutes and show only "Update required" below it. Set it
  after the new release is published, then `npx wrangler deploy`.

Rate-limited per tester (or address) and overall.

The name still says "spotify": the Worker began as a Spotify search proxy, and
renaming it would change the address older app versions use.

## Set up (once)

```sh
npx wrangler d1 create dj-agent-testers          # put its id in wrangler.toml
npx wrangler d1 execute dj-agent-testers --remote --file schema.sql
npx wrangler secret put YOUTUBE_API_KEY          # paste at the prompt
npx wrangler secret put SESSION_SECRET           # any long random string
npx wrangler deploy
```

## Testers

```sh
node scripts/testers.mjs add <username> [note]   # prints their password once
node scripts/testers.mjs list                    # last seen, app version, usage
node scripts/testers.mjs reports                 # problem reports
node scripts/testers.mjs report <id>             # one report; logs saved to a file
node scripts/testers.mjs reset|disable|enable|remove <username>
```

## Tests

```sh
npm test
```
