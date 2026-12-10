// Spotify search proxy for dj-agent-test.
//
// Lets the desktop app search Spotify and browse artists and releases without
// the user connecting their own Spotify account. It holds the app's client
// secret (a Cloudflare secret, never in the app) and uses app-only tokens
// (client credentials), so the 5-user allowlist doesn't apply.
//
// Only public, read-only catalogue endpoints are forwarded, plus one composed
// route (/dj/artist/{id}) that gathers a whole artist page in one request.
// Rate-limited per IP and overall; answers are cached at the edge so repeats
// cost no Spotify quota (and one tester's lookup serves everyone's); if Spotify
// reports the quota is used up, calls stop until it resets. Stores nothing
// about anyone.

const SPOTIFY = "https://api.spotify.com";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const ID = "[A-Za-z0-9]{10,40}";

// Allowed /v1 paths, and how long (seconds) to cache their answers.
const ROUTES = [
  [new RegExp(`^/v1/search$`), 600],
  [new RegExp(`^/v1/artists/${ID}$`), 86_400],
  [new RegExp(`^/v1/artists/${ID}/albums$`), 21_600],
  [new RegExp(`^/v1/albums/${ID}$`), 86_400],
];
const ARTIST_BUNDLE = new RegExp(`^/dj/artist/(${ID})$`);
const BUNDLE_TTL = 86_400;
const MAX_PAGE = 10; // Spotify's page limit for these endpoints on this tier
const LIMITED_FOR = 60; // seconds a rate-limited client is told to wait

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

const refuse = (status, reason, message, headers = {}) =>
  json({ error: { status, reason, message } }, status, headers);

/** A Spotify URL with sorted parameters, so equivalent requests share a cache entry. */
function spotifyUrl(path, params = {}) {
  const q = new URLSearchParams(params);
  const limit = q.get("limit");
  if (limit && Number(limit) > MAX_PAGE) q.set("limit", String(MAX_PAGE));
  q.sort();
  const s = q.toString();
  return `${SPOTIFY}${path}${s ? `?${s}` : ""}`;
}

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

  const cacheGet = (url) => cache.match(new Request(url));
  const cachePut = (url, res) => cache.put(new Request(url), res);

  /** One Spotify GET: from cache if possible; 429s become refusals. */
  async function upstream(target, ttl, env) {
    const hit = await cacheGet(target);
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
        "Cache-Control": res.ok ? `public, max-age=${ttl}` : "no-store",
      },
    });
    if (res.ok) await cachePut(target, out.clone());
    return out;
  }

  /** An artist page in one go: the artist, their first page of albums and
      singles, and three pages of their songs from search (for "Popular"). */
  async function artistBundle(id, env) {
    const key = `${SPOTIFY}/dj/artist/${id}`;
    const hit = await cacheGet(key);
    if (hit) return hit;

    const artistRes = await upstream(spotifyUrl(`/v1/artists/${id}`), 86_400, env);
    if (!artistRes.ok) return artistRes;
    const artist = await artistRes.json();

    const searches = [0, 10, 20].map((offset) => {
      const params = { q: `artist:"${artist.name}"`, type: "track", limit: "10" };
      if (offset) params.offset = String(offset);
      return upstream(spotifyUrl("/v1/search", params), 3600, env);
    });
    const releases = upstream(
      spotifyUrl(`/v1/artists/${id}/albums`, { include_groups: "album,single", limit: "10" }),
      21_600,
      env,
    );
    const [relRes, ...searchRes] = await Promise.all([releases, ...searches]);
    const failedSearch = searchRes.find((r) => !r.ok);
    if (failedSearch) return failedSearch; // e.g. a rate limit: pass it on

    const pages = await Promise.all(searchRes.map((r) => r.json()));
    // Releases have their own Spotify budget; if they're unavailable, the page
    // can still show the artist and Popular. Partial answers aren't cached.
    const rel = relRes.ok ? await relRes.json() : null;
    const out = json(
      { artist, releases: rel, searches: pages },
      200,
      rel ? { "Cache-Control": `public, max-age=${BUNDLE_TTL}` } : {},
    );
    if (rel) await cachePut(key, out.clone());
    return out;
  }

  return async function proxy(request, env) {
    if (request.method !== "GET") return refuse(405, "METHOD", "only GET is allowed");

    const url = new URL(request.url);
    const bundle = url.pathname.match(ARTIST_BUNDLE);
    const route = ROUTES.find(([re]) => re.test(url.pathname));
    if (!route && !bundle) return refuse(404, "NOT_ALLOWED", "not a public catalogue endpoint");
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

    if (bundle) return artistBundle(bundle[1], env);
    const params = Object.fromEntries(url.searchParams);
    return upstream(spotifyUrl(url.pathname, params), route[1], env);
  };
}
