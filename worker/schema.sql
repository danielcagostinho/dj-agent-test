-- Testers and what they use (Cloudflare D1, binding DB). Apply with:
--   npx wrangler d1 execute dj-agent-testers --remote --file schema.sql
-- Accounts are made by the developer (scripts/testers.mjs), never by the app.

CREATE TABLE IF NOT EXISTS testers (
  username    TEXT PRIMARY KEY,
  -- PBKDF2-SHA256 (src/auth.mjs), hex.
  salt        TEXT NOT NULL,
  hash        TEXT NOT NULL,
  -- Bumped on a password reset: older sign-ins stop working.
  token_gen   INTEGER NOT NULL DEFAULT 1,
  disabled    INTEGER NOT NULL DEFAULT 0,
  note        TEXT,
  created_at  TEXT NOT NULL,
  last_seen   TEXT,
  -- From the app's X-DJ-Agent-Client header, e.g. "dj-agent-test/0.8.0 (win32)".
  client      TEXT
);

-- Requests per tester per day, by kind (spotify, artist, yt-video, yt-comments, yt-search).
CREATE TABLE IF NOT EXISTS usage (
  username  TEXT NOT NULL,
  day       TEXT NOT NULL,
  kind      TEXT NOT NULL,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (username, day, kind)
);

-- Problem reports sent from the app, with the logs it attaches.
CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  client      TEXT,
  problem     TEXT,
  note        TEXT,
  logs        TEXT
);
CREATE INDEX IF NOT EXISTS reports_by_user ON reports (username, created_at);

-- Tracklists testers shared for a set (one per tester per set, replaced on each
-- edit): the text and the rows they linked to a catalogue track. Shown to other
-- testers without the username.
CREATE TABLE IF NOT EXISTS tracklists (
  platform    TEXT NOT NULL,
  set_key     TEXT NOT NULL,
  username    TEXT NOT NULL,
  text        TEXT NOT NULL,
  links       TEXT NOT NULL DEFAULT '{}',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (platform, set_key, username)
);

-- Tracklist rows matched to a catalogue track, for every tester: keyed by the
-- row's names (dj_agent/shared_tracklists.row_key), so a track is looked up
-- once. link NULL: looked up, nothing exact (asked again after a while). "by":
-- "auto" (the app's match) or "tester" (a tester linked it; never replaced by auto).
CREATE TABLE IF NOT EXISTS matches (
  key         TEXT PRIMARY KEY,
  link        TEXT,
  by          TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
