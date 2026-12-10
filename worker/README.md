# dj-agent-test search proxy

A Cloudflare Worker that lets the desktop app search Spotify, and browse artists
and releases, without the user connecting their own Spotify account.

- Holds the Spotify app's **client secret** as a Cloudflare secret and uses
  app-only (client credentials) tokens. The secret is never in this repo.
- Forwards only public catalogue GETs: search, artists, an artist's releases,
  releases. Nothing personal (no profiles or playlists).
- Rate limits: 60 requests/min per IP, 300/min overall (Cloudflare rate limiting).
- Caches answers at the edge (search 10 min, artists and releases up to a day).
- If Spotify reports the quota is used up, stops calling it until it resets.
- Stores nothing about anyone.

```bash
npm test                                       # node --test, no network
npx wrangler login --scopes account:read user:read workers:write workers_scripts:write
npx wrangler deploy
npx wrangler secret put SPOTIFY_CLIENT_SECRET  # paste at the prompt, never on the command line
```
