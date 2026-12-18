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

test("an artist bundle is one request that gathers the artist page", async () => {
  const { deps, env, calls } = fakes({
    spotify: (url) => {
      if (url.includes("/v1/artists/") && url.includes("/albums")) return Response.json({ items: ["r"], total: 1 });
      if (url.includes("/v1/artists/")) return Response.json({ id: ID, name: "BICEP" });
      return Response.json({ tracks: { items: [url] } });
    },
  });
  const proxy = createProxy(deps);

  const res = await proxy(req(`/dj/artist/${ID}`), env);
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.artist.name, "BICEP");
  assert.deepEqual(body.releases.items, ["r"]);
  assert.equal(body.searches.length, 3);
  const searches = calls.spotify.filter((c) => c.url.includes("/v1/search"));
  assert.equal(searches.length, 3);
  assert.ok(searches.every((c) => decodeURIComponent(c.url).includes('artist:"BICEP"')));
  assert.equal(calls.limits.length, 1); // one request against the rate limit
});

test("an artist bundle is cached as a whole", async () => {
  const { deps, env, calls } = fakes({
    spotify: (url) =>
      url.includes("/albums")
        ? Response.json({ items: [], total: 0 })
        : url.includes("/v1/artists/")
          ? Response.json({ id: ID, name: "X" })
          : Response.json({ tracks: { items: [] } }),
  });
  const proxy = createProxy(deps);

  await proxy(req(`/dj/artist/${ID}`), env);
  const before = calls.spotify.length;
  await proxy(req(`/dj/artist/${ID}`), env);

  assert.equal(calls.spotify.length, before);
});

test("an artist bundle with a bad id is refused", async () => {
  const { deps, env } = fakes();
  const proxy = createProxy(deps);

  assert.equal((await proxy(req("/dj/artist/../me"), env)).status, 404);
});

test("an artist bundle still answers if only the releases are rate-limited, uncached", async () => {
  const { deps, env, calls } = fakes({
    spotify: (url) =>
      url.includes("/albums")
        ? Response.json({ error: { status: 429 } }, { status: 429, headers: { "Retry-After": "30" } })
        : url.includes("/v1/artists/")
          ? Response.json({ id: ID, name: "X" })
          : Response.json({ tracks: { items: [] } }),
  });
  const proxy = createProxy(deps);

  const res = await proxy(req(`/dj/artist/${ID}`), env);
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.releases, null);
  assert.equal(body.searches.length, 3);
  assert.equal(res.headers.get("Cache-Control"), "no-store");

  const before = calls.spotify.length;
  await proxy(req(`/dj/artist/${ID}`), env);
  assert.ok(calls.spotify.length > before); // not served from cache: tried again
});

// --- YouTube video details (for a saved set's chapters) ----------------------

const VIDEO = "dQw4w9WgXcQ";

function ytFakes(answer) {
  const f = fakes();
  f.env.YOUTUBE_API_KEY = "yt-key";
  const calls = [];
  f.deps.fetch = async (url) => {
    calls.push(url);
    return answer(url);
  };
  return { ...f, ytCalls: calls };
}

test("a video's title and description come from the YouTube Data API", async () => {
  const { deps, env, ytCalls } = ytFakes(() =>
    Response.json({
      items: [{ snippet: { title: "Set", channelTitle: "Ch", description: "0:00 A - B" } }],
    }),
  );
  const res = await createProxy(deps)(req(`/yt/video/${VIDEO}`), env);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    id: VIDEO,
    title: "Set",
    channel: "Ch",
    description: "0:00 A - B",
  });
  assert.match(ytCalls[0], /^https:\/\/www\.googleapis\.com\/youtube\/v3\/videos\?/);
  assert.match(ytCalls[0], /key=yt-key/);
  assert.match(res.headers.get("Cache-Control"), /max-age=86400/);
});

test("a repeat lookup is answered from the cache, and the key never is", async () => {
  const { deps, env, ytCalls, store } = ytFakes(() =>
    Response.json({ items: [{ snippet: { title: "Set", description: "" } }] }),
  );
  const proxy = createProxy(deps);
  await proxy(req(`/yt/video/${VIDEO}`), env);
  await proxy(req(`/yt/video/${VIDEO}`), env);

  assert.equal(ytCalls.length, 1);
  assert.ok([...store.keys()].every((k) => !k.includes("yt-key")));
});

test("an unknown video is a 404; a bad id never reaches YouTube", async () => {
  const { deps, env, ytCalls } = ytFakes(() => Response.json({ items: [] }));
  const proxy = createProxy(deps);
  assert.equal((await proxy(req(`/yt/video/${VIDEO}`), env)).status, 404);
  assert.equal((await proxy(req("/yt/video/bad"), env)).status, 404);
  assert.equal(ytCalls.length, 1);
});

test("without a YouTube key the route says it isn't set up", async () => {
  const { deps, env } = fakes();
  const res = await createProxy(deps)(req(`/yt/video/${VIDEO}`), env);
  assert.equal(res.status, 503);
});

// --- YouTube search (saving sets) --------------------------------------------

function searchFakes(answer, { limitOk = true } = {}) {
  const f = ytFakes(answer);
  f.env.YT_SEARCH = { limit: async () => ({ success: limitOk }) };
  return f;
}

const ytItem = (id, title) => ({
  id: { videoId: id },
  snippet: {
    title,
    channelTitle: "Boiler Room",
    publishedAt: "2024-05-01T00:00:00Z",
    thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } },
  },
});

test("YouTube search returns videos, cached for a day under the normalised query", async () => {
  const { deps, env, ytCalls } = searchFakes(() =>
    Response.json({ items: [ytItem("dQw4w9WgXcQ", "Bicep &amp; Hammer @ Boiler Room")] }),
  );
  const proxy = createProxy(deps);

  const res = await proxy(req("/yt/search?q=Bicep%20Boiler%20Room"), env);
  await proxy(req("/yt/search?q=%20bicep%20boiler%20room%20"), env);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    items: [
      {
        id: "dQw4w9WgXcQ",
        title: "Bicep & Hammer @ Boiler Room",
        channel: "Boiler Room",
        image: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
        published: "2024-05-01T00:00:00Z",
      },
    ],
  });
  assert.equal(ytCalls.length, 1); // the second search was the same, from the cache
  assert.match(ytCalls[0], /search\?/);
  assert.match(ytCalls[0], /type=video/);
  // A search costs the same allowance for 10 videos or 50: ask for 50.
  assert.match(ytCalls[0], /maxResults=50/);
});

test("YouTube searches have their own per-person limit", async () => {
  const { deps, env, ytCalls } = searchFakes(() => Response.json({ items: [] }), {
    limitOk: false,
  });
  const res = await createProxy(deps)(req("/yt/search?q=bicep"), env);
  assert.equal(res.status, 429);
  assert.equal(ytCalls.length, 0);
});

test("when YouTube's daily allowance runs out, searching pauses", async () => {
  const { deps, env, ytCalls } = searchFakes(() =>
    Response.json({ error: { errors: [{ reason: "quotaExceeded" }] } }, { status: 403 }),
  );
  const proxy = createProxy(deps);
  const first = await proxy(req("/yt/search?q=a"), env);
  const second = await proxy(req("/yt/search?q=b"), env);

  assert.equal(first.status, 429);
  assert.equal((await first.json()).error.reason, "QUOTA_EXCEEDED");
  assert.equal(second.status, 429);
  assert.equal(ytCalls.length, 1);
});

test("an empty search is refused without reaching YouTube", async () => {
  const { deps, env, ytCalls } = searchFakes(() => Response.json({ items: [] }));
  assert.equal((await createProxy(deps)(req("/yt/search?q=%20"), env)).status, 400);
  assert.equal(ytCalls.length, 0);
});

// --- YouTube comments (a set's tracklist is often in one) ---------------------

test("a video's top comments come from the YouTube Data API, cached for a day", async () => {
  const { deps, env, ytCalls } = ytFakes(() =>
    Response.json({
      items: [
        {
          snippet: {
            topLevelComment: {
              snippet: { textOriginal: "0:00 A - B\n3:00 C - D", likeCount: 40 },
            },
          },
        },
      ],
    }),
  );
  const proxy = createProxy(deps);
  const res = await proxy(req(`/yt/comments/${VIDEO}`), env);
  await proxy(req(`/yt/comments/${VIDEO}`), env);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    items: [{ text: "0:00 A - B\n3:00 C - D", likes: 40 }],
  });
  assert.equal(ytCalls.length, 1);
  assert.match(ytCalls[0], /commentThreads\?/);
  assert.match(ytCalls[0], /order=relevance/);
});

test("a video with comments turned off has none, not an error", async () => {
  const { deps, env } = ytFakes(() =>
    Response.json({ error: { errors: [{ reason: "commentsDisabled" }] } }, { status: 403 }),
  );
  const res = await createProxy(deps)(req(`/yt/comments/${VIDEO}`), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { items: [] });
});
