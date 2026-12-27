// Testers, their usage and their problem reports, in Cloudflare D1 (schema.sql).
// Stores only what the developer needs to support testers: who signed in,
// which app version, how many requests of each kind a day (not what they
// searched), and the reports they choose to send.

const MAX_LOGS = 400_000; // characters of logs kept per report
const MAX_NOTE = 5_000;
export const REPORTS_PER_DAY = 20;

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

export const SHARED_SHOWN = 5; // tracklists a set offers others, newest first

export function testerStore(db, now = Date.now) {
  const iso = () => new Date(now()).toISOString();
  return {
    get: (username) =>
      db
        .prepare("SELECT * FROM testers WHERE username = ?")
        .bind(username)
        .first(),

    /** Seen now, on this app version. */
    touch: (username, client) =>
      db
        .prepare(
          "UPDATE testers SET last_seen = ?, client = COALESCE(?, client) WHERE username = ?",
        )
        .bind(iso(), client ?? null, username)
        .run(),

    count: (username, kind) =>
      db
        .prepare(
          `INSERT INTO usage (username, day, kind, count) VALUES (?, ?, ?, 1)
           ON CONFLICT (username, day, kind) DO UPDATE SET count = count + 1`,
        )
        .bind(username, day(now()), kind)
        .run(),

    reportsToday: async (username) =>
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS n FROM reports WHERE username = ? AND created_at >= ?",
          )
          .bind(username, day(now()))
          .first()
      )?.n ?? 0,

    addReport: async (username, { problem, note, logs, client }) => {
      const r = await db
        .prepare(
          `INSERT INTO reports (username, created_at, client, problem, note, logs)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          username,
          iso(),
          client ?? null,
          String(problem ?? "").slice(0, 200),
          String(note ?? "").slice(0, MAX_NOTE),
          // The end of the logs is what matters: keep that.
          String(logs ?? "").slice(-MAX_LOGS),
        )
        .run();
      return r?.meta?.last_row_id ?? null;
    },

    /** The tracklists shared for a set, newest first (`mine`: `username`'s). */
    tracklists: async (platform, key, username) =>
      (
        await db
          .prepare(
            `SELECT username, text, links, updated_at FROM tracklists
             WHERE platform = ? AND set_key = ? ORDER BY updated_at DESC LIMIT ?`,
          )
          .bind(platform, key, SHARED_SHOWN)
          .all()
      ).results.map((r) => ({
        text: r.text,
        links: JSON.parse(r.links || "{}"),
        updated_at: r.updated_at,
        mine: r.username === username,
      })),

    /** `username`'s tracklist for a set, replacing theirs; empty takes it back. */
    shareTracklist: (platform, key, username, text, links) =>
      text
        ? db
            .prepare(
              `INSERT INTO tracklists (platform, set_key, username, text, links, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT (platform, set_key, username)
               DO UPDATE SET text = excluded.text, links = excluded.links, updated_at = excluded.updated_at`,
            )
            .bind(platform, key, username, text, JSON.stringify(links), iso())
            .run()
        : db
            .prepare(
              "DELETE FROM tracklists WHERE platform = ? AND set_key = ? AND username = ?",
            )
            .bind(platform, key, username)
            .run(),
  };
}
