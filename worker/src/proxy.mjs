// The proxy for dj-agent-test (a Cloudflare Worker).
//
// Holds the YouTube Data API key (a Cloudflare secret, never in the app) and
// answers: /yt/video/{id} (a video's description, for a saved set's
// chapters), /yt/comments/{id} (its top comments, where tracklists often are)
// and /yt/search (finding sets to save). Rate-limited per tester (or address)
// and overall; answers are cached at the edge, so a repeat costs no YouTube
// allowance, and searching pauses when YouTube says the day's allowance is
// used up.
//
// Testers sign in with an account the developer made (POST /auth/login → a
// token the app sends as "Authorization: Bearer …"); with REQUIRE_LOGIN
// "true" nothing else is answered without one. Each tester's requests are
// counted per day by kind (not what they searched), and they can send problem
// reports with the app's logs (POST /report). See src/testers.mjs.
//
// MIN_VERSION ("0.8.1") forces an update: older apps are refused everything
// (426 UPGRADE), and GET /version tells newer ones, which lock themselves below it.
//
// (The Worker's name still says "spotify": it began as a Spotify search proxy,
// and renaming it would change the address older app versions use.)

import {
  USERNAME,
  hashPassword,
  readToken,
  sameText,
  signToken,
} from "./auth.mjs";
import { REPORTS_PER_DAY, testerStore } from "./testers.mjs";

// A YouTube video's title and description (where its chapters are), for a
// saved set's tracklist. Needs YOUTUBE_API_KEY (a Cloudflare secret).
const YT_VIDEO = /^\/yt\/video\/([A-Za-z0-9_-]{11})$/;
// Its top comments: a set's tracklist is often posted (or pinned) there.
const YT_COMMENTS = /^\/yt\/comments\/([A-Za-z0-9_-]{11})$/;
const YT_COMMENTS_API = "https://www.googleapis.com/youtube/v3/commentThreads";
const YT_API = "https://www.googleapis.com/youtube/v3/videos";
// Searching videos (to save a set). Costs YouTube 100 units of a 10,000/day
// allowance, so answers are cached for a day under the normalised query and
// each person has their own limit (YT_SEARCH).
const YT_SEARCH = "https://www.googleapis.com/youtube/v3/search";
const SEARCH_TTL = 86_400;
const QUOTA_PAUSE = 3600; // retry YouTube an hour after it says the allowance is used up

/** YouTube sends titles HTML-escaped. */
const unescape = (s) =>
  (s ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const VIDEO_TTL = 86_400; // a video's details and comments are kept a day
const LIMITED_FOR = 60; // seconds a rate-limited client is told to wait
const TESTER_TTL = 60_000; // a tester's row is re-read after this (a disable takes effect)
const TOUCH_EVERY = 600_000; // "last seen" is written at most this often per tester
const MAX_REPORT = 600_000; // bytes in a report request

const json = (body, status = 200, headers = {}) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });

const refuse = (status, reason, message, headers = {}, extra = {}) =>
  json({ error: { status, reason, message, ...extra } }, status, headers);

/** "dj-agent-test/0.8.0 (win32)" → [0, 8, 0]; null for a dev run ("…/dev").
 *  Before 0.8 the app sent "dj-agent-test/0.4 (+…)" whatever its version. */
export function clientVersion(header) {
  const m = /^dj-agent-test\/(\d+)\.(\d+)(?:\.(\d+))?/.exec(header ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** Is the app that sent `header` older than MIN_VERSION ("0.8.1")? */
function tooOld(header, min) {
  const have = clientVersion(header);
  const want = clientVersion(`dj-agent-test/${min ?? ""}`);
  if (!have || !want) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== want[i]) return have[i] < want[i];
  return false;
}

export function createProxy({ fetch, cache, now = Date.now }) {
  const cacheGet = (url) => cache.match(new Request(url));
  const cachePut = (url, res) => cache.put(new Request(url), res);

  async function youtubeVideo(id, env) {
    if (!env.YOUTUBE_API_KEY)
      return refuse(503, "NOT_CONFIGURED", "YouTube lookups aren't set up");
    const key = `${YT_API}?id=${id}&part=snippet`; // the cache key never holds the API key
    const hit = await cacheGet(key);
    if (hit) return hit;
    const res = await fetch(
      `${key}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`,
    );
    if (!res.ok)
      return refuse(502, "YOUTUBE", `YouTube answered ${res.status}`);
    const snippet = (await res.json())?.items?.[0]?.snippet;
    if (!snippet)
      return refuse(404, "NOT_FOUND", "no such video (or it's private)");
    const out = json(
      {
        id,
        title: snippet.title ?? "",
        channel: snippet.channelTitle ?? null,
        description: snippet.description ?? "",
      },
      200,
      { "Cache-Control": `public, max-age=${VIDEO_TTL}` },
    );
    await cachePut(key, out.clone());
    return out;
  }

  async function youtubeComments(id, env) {
    if (!env.YOUTUBE_API_KEY)
      return refuse(503, "NOT_CONFIGURED", "YouTube lookups aren't set up");
    const key = `${YT_COMMENTS_API}?maxResults=20&order=relevance&part=snippet&textFormat=plainText&videoId=${id}`;
    const hit = await cacheGet(key);
    if (hit) return hit;
    const res = await fetch(
      `${key}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`,
    );
    let items = [];
    if (res.ok) {
      items = ((await res.json())?.items ?? [])
        .map((t) => t?.snippet?.topLevelComment?.snippet)
        .filter(Boolean)
        .map((c) => ({ text: c.textOriginal ?? "", likes: c.likeCount ?? 0 }));
    } else {
      const body = await res.json().catch(() => ({}));
      const reasons = (body?.error?.errors ?? []).map((e) => e.reason);
      // Comments turned off: simply none. Anything else is an error.
      if (!reasons.includes("commentsDisabled")) {
        return refuse(502, "YOUTUBE", `YouTube answered ${res.status}`);
      }
    }
    const out = json({ items }, 200, {
      "Cache-Control": `public, max-age=${VIDEO_TTL}`,
    });
    await cachePut(key, out.clone());
    return out;
  }

  let ytPausedUntil = 0;

  async function youtubeSearch(query, env, ip) {
    const q = (query ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase()
      .slice(0, 200);
    if (!q) return refuse(400, "EMPTY", "search for something");
    if (!env.YOUTUBE_API_KEY)
      return refuse(503, "NOT_CONFIGURED", "YouTube lookups aren't set up");
    const params = new URLSearchParams({
      part: "snippet",
      type: "video",
      // A search costs YouTube's allowance the same for 10 videos or 50.
      maxResults: "50",
      q,
    });
    params.sort();
    const key = `${YT_SEARCH}?${params}`; // never holds the API key
    const hit = await cacheGet(key);
    if (hit) return hit;

    if (now() < ytPausedUntil) {
      const wait = Math.ceil((ytPausedUntil - now()) / 1000);
      return refuse(429, "QUOTA_EXCEEDED", "YouTube search allowance used up", {
        "Retry-After": String(wait),
      });
    }
    if (env.YT_SEARCH && !(await env.YT_SEARCH.limit({ key: ip })).success) {
      return refuse(429, "PROXY_RATE_LIMIT", "too many searches; slow down", {
        "Retry-After": String(LIMITED_FOR),
      });
    }

    const res = await fetch(
      `${key}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`,
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const reasons = (body?.error?.errors ?? []).map((e) => e.reason);
      if (
        res.status === 403 &&
        reasons.some((r) => /quota|rateLimit/i.test(r))
      ) {
        ytPausedUntil = now() + QUOTA_PAUSE * 1000;
        return refuse(
          429,
          "QUOTA_EXCEEDED",
          "YouTube search allowance used up",
          {
            "Retry-After": String(QUOTA_PAUSE),
          },
        );
      }
      return refuse(502, "YOUTUBE", `YouTube answered ${res.status}`);
    }
    const items = ((await res.json())?.items ?? [])
      .filter((it) => it?.id?.videoId)
      .map((it) => ({
        id: it.id.videoId,
        title: unescape(it.snippet?.title),
        channel: unescape(it.snippet?.channelTitle) || null,
        image:
          it.snippet?.thumbnails?.medium?.url ??
          it.snippet?.thumbnails?.default?.url ??
          null,
        published: it.snippet?.publishedAt ?? null,
      }));
    const out = json({ items }, 200, {
      "Cache-Control": `public, max-age=${SEARCH_TTL}`,
    });
    await cachePut(key, out.clone());
    return out;
  }

  // Testers' rows for a minute, and when each was last marked seen.
  const testers = new Map(); // username -> { row, at }
  const touched = new Map(); // username -> ms

  async function tester(store, username) {
    const hit = testers.get(username);
    if (hit && now() - hit.at < TESTER_TTL) return hit.row;
    const row = (await store.get(username)) ?? null;
    testers.set(username, { row, at: now() });
    return row;
  }

  /** The signed-in tester, null if no token was sent, or "bad" for a token
   *  that's forged, from before a password reset, or for a disabled account. */
  async function whoIs(request, env, store) {
    const auth = request.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return null;
    const t = await readToken(env.SESSION_SECRET, auth.slice(7));
    if (!t || !store) return "bad";
    const row = await tester(store, t.u);
    if (!row || row.disabled || row.token_gen !== t.g) return "bad";
    return t.u;
  }

  function seen(store, username, request, ctx) {
    const last = touched.get(username) ?? 0;
    if (now() - last < TOUCH_EVERY) return;
    touched.set(username, now());
    later(ctx, store.touch(username, request.headers.get("X-DJ-Agent-Client")));
  }

  const later = (ctx, promise) =>
    ctx?.waitUntil
      ? ctx.waitUntil(promise.catch(() => {}))
      : promise.catch(() => {});

  async function login(request, env, store) {
    if (request.method !== "POST") return refuse(405, "METHOD", "use POST");
    if (!store || !env.SESSION_SECRET)
      return refuse(503, "NO_ACCOUNTS", "sign-in isn't set up");
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (env.LOGIN && !(await env.LOGIN.limit({ key: ip })).success) {
      return refuse(429, "PROXY_RATE_LIMIT", "too many tries; wait a minute", {
        "Retry-After": String(LIMITED_FOR),
      });
    }
    const body = await request.json().catch(() => ({}));
    const username = String(body?.username ?? "")
      .trim()
      .toLowerCase();
    const password = String(body?.password ?? "");
    const wrong = () => refuse(401, "BAD_LOGIN", "wrong username or password");
    if (!USERNAME.test(username) || !password) return wrong();
    const row = await store.get(username);
    // Hash even for an unknown name, so a reply's timing doesn't say which exist.
    const hash = await hashPassword(password, row?.salt ?? "no-such-tester");
    if (!row || row.disabled || !sameText(hash, row.hash)) return wrong();
    testers.set(username, { row, at: now() });
    touched.set(username, now());
    await store
      .touch(username, request.headers.get("X-DJ-Agent-Client"))
      .catch(() => {});
    return json({
      username,
      token: await signToken(env.SESSION_SECRET, username, row.token_gen),
    });
  }

  async function report(request, env, store, who) {
    if (request.method !== "POST") return refuse(405, "METHOD", "use POST");
    if (!who || who === "bad")
      return refuse(401, "LOGIN", "sign in to send a report");
    const text = await request.text();
    if (text.length > MAX_REPORT)
      return refuse(413, "TOO_BIG", "report too large");
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return refuse(400, "BAD_REPORT", "not JSON");
    }
    if ((await store.reportsToday(who)) >= REPORTS_PER_DAY) {
      return refuse(429, "REPORT_LIMIT", "that's enough reports for today");
    }
    const id = await store.addReport(who, {
      ...body,
      client: request.headers.get("X-DJ-Agent-Client"),
    });
    return json({ id });
  }

  return async function proxy(request, env, ctx) {
    const url = new URL(request.url);
    // The oldest app version still answered: the app asks on launch, and shows
    // "Update required" below it. Older versions are refused everything.
    if (url.pathname === "/version")
      return json({ min_version: env.MIN_VERSION || null });
    if (tooOld(request.headers.get("X-DJ-Agent-Client"), env.MIN_VERSION)) {
      return refuse(
        426,
        "UPGRADE",
        "this version of dj-agent-test is too old: update it",
        {},
        {
          min_version: env.MIN_VERSION,
        },
      );
    }
    const store = env.DB ? testerStore(env.DB, now) : null;
    if (url.pathname === "/auth/login") return login(request, env, store);
    if (url.pathname === "/report") {
      return report(request, env, store, await whoIs(request, env, store));
    }
    if (url.pathname === "/auth/me") {
      const who = await whoIs(request, env, store);
      if (!who || who === "bad") return refuse(401, "LOGIN", "not signed in");
      return json({ username: who });
    }
    if (request.method !== "GET")
      return refuse(405, "METHOD", "only GET is allowed");

    const video = url.pathname.match(YT_VIDEO);
    const ytSearch = url.pathname === "/yt/search";
    const comments = url.pathname.match(YT_COMMENTS);
    if (!video && !ytSearch && !comments) {
      return refuse(404, "NOT_ALLOWED", "not one of the proxy's endpoints");
    }
    // Not a secret (the app is open source): it only keeps out casual scripts.
    if (!request.headers.get("X-DJ-Agent-Client")) {
      return refuse(403, "CLIENT", "dj-agent-test only");
    }

    const who = await whoIs(request, env, store);
    if (who === "bad") return refuse(401, "LOGIN", "sign in again");
    if (!who && env.REQUIRE_LOGIN === "true") {
      return refuse(401, "LOGIN", "sign in to dj-agent-test");
    }
    if (who) {
      seen(store, who, request, ctx);
      const kind = video ? "yt-video" : comments ? "yt-comments" : "yt-search";
      later(ctx, store.count(who, kind));
    }

    // Each tester has their own limit; without a sign-in, each address.
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const key = who ? `tester:${who}` : ip;
    const [perIp, overall] = await Promise.all([
      env.PER_IP.limit({ key }),
      env.GLOBAL.limit({ key: "all" }),
    ]);
    if (!perIp.success || !overall.success) {
      return refuse(429, "PROXY_RATE_LIMIT", "too many requests; slow down", {
        "Retry-After": String(LIMITED_FOR),
      });
    }

    if (video) return youtubeVideo(video[1], env);
    if (comments) return youtubeComments(comments[1], env);
    return youtubeSearch(url.searchParams.get("q"), env, key);
  };
}
