// Tests for the proxy (worker/src/proxy.mjs). Network, cache,
// rate limiters and clock are all faked: nothing reaches YouTube or Cloudflare.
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
        return Response.json({
          access_token: `app-token-${calls.token}`,
          expires_in: 3600,
        });
      }
      calls.spotify.push({ url, auth: init.headers?.Authorization });
      return spotify
        ? spotify(url, calls.spotify.length)
        : Response.json({ ok: true });
    },
  };
  const env = {
    SPOTIFY_CLIENT_ID: "cid",
    SPOTIFY_CLIENT_SECRET: "secret",
    PER_IP: {
      limit: async ({ key }) => (calls.limits.push(key), { success: limitOk }),
    },
    GLOBAL: { limit: async () => ({ success: true }) },
  };
  return { deps, env, calls, store };
}

const req = (path, headers = {}) =>
  new Request(`https://proxy.example${path}`, {
    headers: {
      "X-DJ-Agent-Client": "dj-agent-test/0.3.0",
      "CF-Connecting-IP": "1.2.3.4",
      ...headers,
    },
  });

test("only the proxy's own endpoints are answered", async () => {
  const { deps, env } = fakes();
  const proxy = createProxy(deps);
  for (const path of [
    "/v1/search?q=x",
    `/v1/artists/${ID}`,
    `/dj/artist/${ID}`,
    "/v1/me",
  ]) {
    assert.equal((await proxy(req(path), env)).status, 404, path);
  }
});

test("only GET is allowed", async () => {
  const { deps, env } = fakes();
  const proxy = createProxy(deps);
  const post = new Request("https://proxy.example/yt/search?q=x", {
    method: "POST",
    headers: { "X-DJ-Agent-Client": "dj-agent-test/0.3.0" },
  });

  assert.equal((await proxy(post, env)).status, 405);
});

test("requests without the app's client header are refused", async () => {
  const { deps, env } = fakes();
  const proxy = createProxy(deps);
  const bare = new Request("https://proxy.example/yt/search?q=x");

  assert.equal((await proxy(bare, env)).status, 403);
});

test("over the per-IP limit gets a 429 without reaching YouTube", async () => {
  const { deps, env, calls } = fakes({ limitOk: false });
  const proxy = createProxy(deps);

  const res = await proxy(req("/yt/video/dQw4w9WgXcQ"), env);

  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("Retry-After")) > 0);
  assert.equal((await res.json()).error.reason, "PROXY_RATE_LIMIT");
  assert.deepEqual(calls.limits, ["1.2.3.4"]);
  assert.equal(calls.spotify.length, 0);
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
      items: [
        {
          snippet: {
            title: "Set",
            channelTitle: "Ch",
            description: "0:00 A - B",
          },
        },
      ],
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
  assert.match(
    ytCalls[0],
    /^https:\/\/www\.googleapis\.com\/youtube\/v3\/videos\?/,
  );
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
    thumbnails: {
      medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` },
    },
  },
});

test("YouTube search returns videos, cached for a day under the normalised query", async () => {
  const { deps, env, ytCalls } = searchFakes(() =>
    Response.json({
      items: [ytItem("dQw4w9WgXcQ", "Bicep &amp; Hammer @ Boiler Room")],
    }),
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
  const { deps, env, ytCalls } = searchFakes(
    () => Response.json({ items: [] }),
    {
      limitOk: false,
    },
  );
  const res = await createProxy(deps)(req("/yt/search?q=bicep"), env);
  assert.equal(res.status, 429);
  assert.equal(ytCalls.length, 0);
});

test("when YouTube's daily allowance runs out, searching pauses", async () => {
  const { deps, env, ytCalls } = searchFakes(() =>
    Response.json(
      { error: { errors: [{ reason: "quotaExceeded" }] } },
      { status: 403 },
    ),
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
  const { deps, env, ytCalls } = searchFakes(() =>
    Response.json({ items: [] }),
  );
  assert.equal(
    (await createProxy(deps)(req("/yt/search?q=%20"), env)).status,
    400,
  );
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
              snippet: {
                textOriginal: "0:00 A - B\n3:00 C - D",
                likeCount: 40,
              },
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
    Response.json(
      { error: { errors: [{ reason: "commentsDisabled" }] } },
      { status: 403 },
    ),
  );
  const res = await createProxy(deps)(req(`/yt/comments/${VIDEO}`), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { items: [] });
});
