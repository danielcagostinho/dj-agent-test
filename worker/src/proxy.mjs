// Spotify search proxy for dj-agent-test.
//
// Lets the desktop app search Spotify and browse artists and releases without
// the user connecting their own Spotify account. It holds the app's client
// secret (a Cloudflare secret, never in the app) and uses app-only tokens
// (client credentials), so the 5-user allowlist doesn't apply.
//
// Only public, read-only catalogue endpoints are forwarded. Rate-limited per IP
// and overall; answers are cached at the edge so repeats cost no Spotify quota;
// if Spotify reports the quota is used up, calls stop until it resets. Stores
// nothing about anyone.

const SPOTIFY = "https://api.spotify.com";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const ID = "[A-Za-z0-9]{10,40}";

// Allowed paths, and how long (seconds) to cache their answers.
const ROUTES = [
  [new RegExp(`^/v1/search$`), 600],
  [new RegExp(`^/v1/artists/${ID}$`), 86_400],
  [new RegExp(`^/v1/artists/${ID}/albums$`), 21_600],
  [new RegExp(`^/v1/albums/${ID}$`), 86_400],
];
const MAX_PAGE = 10; // Spotify's page limit for these endpoints on this tier
const LIMITED_FOR = 60; // seconds a rate-limited client is told to wait

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

const refuse = (status, reason, message, headers = {}) =>
  json({ error: { status, reason, message } }, status, headers);

export function createProxy({ fetch, cache, now = Date.now }) {
  let token = null; // { value, expiresAt }
  let pausedUntil = 0; // set when Spotify says the quota is exhausted

  async function appToken(env, force = false) {
    if (!force && token && token.expiresAt - 60_000 > now()) return token.value;
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!res.ok) throw new Error(`token request failed: ${res.status}`);
    const t = await res.json();
    token = { value: t.access_token, expiresAt: now() + (t.expires_in ?? 3600) * 1000 };
    return token.value;
  }

  return async function proxy(request, env) {
    if (request.method !== "GET") return refuse(405, "METHOD", "only GET is allowed");

    const url = new URL(request.url);
    const route = ROUTES.find(([re]) => re.test(url.pathname));
    if (!route) return refuse(404, "NOT_ALLOWED", "not a public catalogue endpoint");
    // Not a secret (the app is open source): it only keeps out casual scripts.
    if (!request.headers.get("X-DJ-Agent-Client")) {
      return refuse(403, "CLIENT", "dj-agent-test only");
    }

    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const [perIp, overall] = await Promise.all([
      env.PER_IP.limit({ key: ip }),
      env.GLOBAL.limit({ key: "all" }),
    ]);
    if (!perIp.success || !overall.success) {
      return refuse(429, "PROXY_RATE_LIMIT", "too many requests; slow down", {
        "Retry-After": String(LIMITED_FOR),
      });
    }

    // Normalise the page size, then answer from cache if we can.
    const limit = url.searchParams.get("limit");
    if (limit && Number(limit) > MAX_PAGE) url.searchParams.set("limit", String(MAX_PAGE));
    url.searchParams.sort();
    const target = `${SPOTIFY}${url.pathname}?${url.searchParams}`.replace(/\?$/, "");
    const cacheKey = new Request(target);
    const hit = await cache.match(cacheKey);
    if (hit) return hit;

    if (now() < pausedUntil) {
      const wait = Math.ceil((pausedUntil - now()) / 1000);
      return refuse(429, "QUOTA_EXCEEDED", "Spotify quota used up", { "Retry-After": String(wait) });
    }

    let res;
    for (const force of [false, true]) {
      const auth = `Bearer ${await appToken(env, force)}`;
      res = await fetch(target, { headers: { Authorization: auth } });
      if (res.status !== 401) break; // a rejected token: refresh once and retry
    }

    if (res.status === 429) {
      const retry = Number(res.headers.get("Retry-After")) || LIMITED_FOR;
      const body = await res.json().catch(() => ({}));
      const reason = body?.error?.reason;
      if (reason === "QUOTA_EXCEEDED") pausedUntil = now() + retry * 1000;
      return refuse(429, reason ?? "SPOTIFY_RATE_LIMIT", "Spotify rate limit", {
        "Retry-After": String(retry),
      });
    }

    const body = await res.text();
    const out = new Response(body, {
      status: res.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": res.ok ? `public, max-age=${route[1]}` : "no-store",
      },
    });
    if (res.ok) await cache.put(cacheKey, out.clone());
    return out;
  };
}
