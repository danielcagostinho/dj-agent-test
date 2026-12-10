// Tests for the Spotify search proxy (worker/src/proxy.mjs). Network, cache,
// rate limiters and clock are all faked: nothing reaches Spotify or Cloudflare.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createProxy } from "../src/proxy.mjs";

const ID = "73A3bLnfnz5BoQjb4gNCga";

function fakes({ spotify, limitOk = true } = {}) {
  const calls = { spotify: [], token: 0, limits: [] };
  const store = new Map();
  const deps = {
    now: () => 1_000_000,
    cache: {
      // Like the Workers Cache API: keyed by the request's URL.
      match: async (key) => store.get(key.url)?.clone(),
      put: async (key, res) => void store.set(key.url, res),
    },
    fetch: async (url, init = {}) => {
      if (url.startsWith("https://accounts.spotify.com/api/token")) {
        calls.token += 1;
        return Response.json({ access_token: `app-token-${calls.token}`, expires_in: 3600 });
      }
      calls.spotify.push({ url, auth: init.headers?.Authorization });
      return spotify ? spotify(url, calls.spotify.length) : Response.json({ ok: true });
    },
  };
  const env = {
    SPOTIFY_CLIENT_ID: "cid",
    SPOTIFY_CLIENT_SECRET: "secret",
    PER_IP: { limit: async ({ key }) => (calls.limits.push(key), { success: limitOk }) },
    GLOBAL: { limit: async () => ({ success: true }) },
  };
  return { deps, env, calls, store };
}

const req = (path, headers = {}) =>
  new Request(`https://proxy.example${path}`, {
    headers: { "X-DJ-Agent-Client": "dj-agent-test/0.3.0", "CF-Connecting-IP": "1.2.3.4", ...headers },
  });

test("search is forwarded to Spotify with an app token", async () => {
  const { deps, env, calls } = fakes();
  const proxy = createProxy(deps);

  const res = await proxy(req("/v1/search?q=bicep&type=track&limit=10"), env);

  assert.equal(res.status, 200);
  // Parameters are sorted so equivalent searches share one cache entry.
  assert.equal(calls.spotify[0].url, "https://api.spotify.com/v1/search?limit=10&q=bicep&type=track");
  assert.equal(calls.spotify[0].auth, "Bearer app-token-1");
});

test("only the public, read-only endpoints are allowed", async () => {
  const { deps, env, calls } = fakes();
  const proxy = createProxy(deps);

  for (const path of ["/v1/me", "/v1/me/playlists", `/v1/playlists/${ID}/items`, "/v1/users/x"]) {
    assert.equal((await proxy(req(path), env)).status, 404, path);
  }
  for (const path of [`/v1/artists/${ID}`, `/v1/artists/${ID}/albums`, `/v1/albums/${ID}`]) {
    assert.equal((await proxy(req(path), env)).status, 200, path);
  }
  assert.equal(calls.spotify.length, 3);
});

test("only GET is allowed", async () => {
  const { deps, env } = fakes();
  const proxy = createProxy(deps);
  const post = new Request("https://proxy.example/v1/search?q=x&type=track", {
    method: "POST",
    headers: { "X-DJ-Agent-Client": "dj-agent-test/0.3.0" },
  });

  assert.equal((await proxy(post, env)).status, 405);
});

test("requests without the app's client header are refused", async () => {
  const { deps, env } = fakes();
  const proxy = createProxy(deps);
  const bare = new Request("https://proxy.example/v1/search?q=x&type=track");

  assert.equal((await proxy(bare, env)).status, 403);
});

test("over the per-IP limit gets a 429 without reaching Spotify", async () => {
  const { deps, env, calls } = fakes({ limitOk: false });
  const proxy = createProxy(deps);

  const res = await proxy(req("/v1/search?q=x&type=track"), env);

  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("Retry-After")) > 0);
  assert.equal((await res.json()).error.reason, "PROXY_RATE_LIMIT");
  assert.deepEqual(calls.limits, ["1.2.3.4"]);
  assert.equal(calls.spotify.length, 0);
});

test("the page size is capped at Spotify's limit", async () => {
  const { deps, env, calls } = fakes();
  const proxy = createProxy(deps);

  await proxy(req("/v1/search?q=x&type=track&limit=50"), env);

  assert.match(calls.spotify[0].url, /limit=10/);
});

test("answers are cached, so a repeat doesn't spend Spotify quota", async () => {
  const { deps, env, calls } = fakes();
  const proxy = createProxy(deps);

  await proxy(req("/v1/search?q=bicep&type=track"), env);
  const again = await proxy(req("/v1/search?q=bicep&type=track"), env);

  assert.equal(again.status, 200);
  assert.equal(calls.spotify.length, 1);
});

test("the app token is reused until it expires", async () => {
  const { deps, env, calls } = fakes();
  const proxy = createProxy(deps);

  await proxy(req("/v1/search?q=a&type=track"), env);
  await proxy(req("/v1/search?q=b&type=track"), env);

  assert.equal(calls.token, 1);
});

test("an exhausted Spotify quota stops calls until it resets", async () => {
  const { deps, env, calls } = fakes({
    spotify: () =>
      Response.json(
        { error: { status: 429, reason: "QUOTA_EXCEEDED" } },
        { status: 429, headers: { "Retry-After": "3600" } },
      ),
  });
  const proxy = createProxy(deps);

  const first = await proxy(req("/v1/search?q=a&type=track"), env);
  const second = await proxy(req("/v1/search?q=b&type=track"), env);

  assert.equal(first.status, 429);
  assert.equal(second.status, 429);
  assert.equal((await second.json()).error.reason, "QUOTA_EXCEEDED");
  assert.equal(calls.spotify.length, 1); // the second never reached Spotify
});

test("a rejected app token is refreshed once", async () => {
  const { deps, env, calls } = fakes({
    spotify: (_url, n) => (n === 1 ? new Response("", { status: 401 }) : Response.json({ ok: 1 })),
  });
  const proxy = createProxy(deps);

  const res = await proxy(req("/v1/search?q=a&type=track"), env);

  assert.equal(res.status, 200);
  assert.equal(calls.token, 2);
});
