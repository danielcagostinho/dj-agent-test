// Tester accounts, usage and reports (src/auth.mjs, src/testers.mjs and the
// proxy's sign-in). D1 is played by Node's own SQLite with schema.sql.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  hashPassword,
  newPassword,
  newSalt,
  readToken,
  signToken,
} from "../src/auth.mjs";
import { createProxy } from "../src/proxy.mjs";

/** D1's prepare/bind/first/run/all over an in-memory SQLite database. */
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const prepare = (sql) => {
    const make = (args) => ({
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      run: async () => {
        const r = db.prepare(sql).run(...args);
        return {
          meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes },
        };
      },
    });
    return { bind: (...args) => make(args), ...make([]) };
  };
  return { prepare, raw: db };
}

async function addTester(db, username, password, extra = {}) {
  const salt = newSalt();
  db.raw
    .prepare(
      "INSERT INTO testers (username, salt, hash, token_gen, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      username,
      salt,
      await hashPassword(password, salt),
      extra.gen ?? 1,
      extra.disabled ?? 0,
      "2026-12-26",
    );
}

function setup({ requireLogin = false, minVersion } = {}) {
  const db = d1();
  const limits = [];
  const pending = [];
  const env = {
    YOUTUBE_API_KEY: "yt-key",
    SESSION_SECRET: "session-secret",
    DB: db,
    REQUIRE_LOGIN: requireLogin ? "true" : "false",
    ...(minVersion ? { MIN_VERSION: minVersion } : {}),
    PER_IP: { limit: async ({ key }) => (limits.push(key), { success: true }) },
    GLOBAL: { limit: async () => ({ success: true }) },
  };
  const store = new Map();
  const proxy = createProxy({
    now: () => Date.parse("2026-12-26T12:00:00Z"),
    cache: {
      match: async (key) => store.get(key.url)?.clone(),
      put: async (key, res) => void store.set(key.url, res),
    },
    fetch: async () =>
      Response.json({ items: [{ snippet: { title: "T", description: "" } }] }),
  });
  const ctx = { waitUntil: (p) => pending.push(p) };
  const call = async (request) => {
    const res = await proxy(request, env, ctx);
    await Promise.all(pending.splice(0));
    return res;
  };
  return { db, env, call, limits };
}

const CLIENT = {
  "X-DJ-Agent-Client": "dj-agent-test/0.8.0 (win32)",
  "CF-Connecting-IP": "1.2.3.4",
};
const get = (path, token) =>
  new Request(`https://proxy.example${path}`, {
    headers: {
      ...CLIENT,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
const post = (path, body, token) =>
  new Request(`https://proxy.example${path}`, {
    method: "POST",
    headers: {
      ...CLIENT,
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function signIn(
  call,
  username = "alex",
  password = "kite-1234-moss-5678",
) {
  const res = await call(post("/auth/login", { username, password }));
  return { res, body: await res.json() };
}

test("passwords are salted and hashed; tokens can't be forged", async () => {
  const salt = newSalt();
  const h = await hashPassword("pw", salt);
  assert.equal(h.length, 64);
  assert.notEqual(h, await hashPassword("pw", newSalt()));
  assert.match(newPassword(), /^[a-z]+-\d{4}-[a-z]+-\d{4}$/);

  const token = await signToken("s", "alex", 1);
  assert.deepEqual(await readToken("s", token), { u: "alex", g: 1 });
  assert.equal(await readToken("other-secret", token), null);
  const [payload, sig] = token.split(".");
  const forged = btoa(JSON.stringify({ u: "boss", g: 1 })).replace(/=+$/, "");
  assert.equal(await readToken("s", `${forged}.${sig}`), null);
  assert.equal(await readToken("s", payload), null);
});

test("a tester signs in with the account they were given", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "kite-1234-moss-5678");

  const { res, body } = await signIn(call, " Alex ", "kite-1234-moss-5678");
  assert.equal(res.status, 200);
  assert.equal(body.username, "alex");
  assert.ok(body.token);
  const me = await call(get("/auth/me", body.token));
  assert.deepEqual(await me.json(), { username: "alex" });

  const row = db.raw.prepare("SELECT last_seen, client FROM testers").get();
  assert.equal(row.client, "dj-agent-test/0.8.0 (win32)");
  assert.ok(row.last_seen);
});

test("a wrong password or unknown name gets the same answer", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "right");
  for (const [u, p] of [
    ["alex", "wrong"],
    ["nobody", "right"],
    ["", ""],
    ["x y", "right"],
  ]) {
    const { res, body } = await signIn(call, u, p);
    assert.equal(res.status, 401, `${u}/${p}`);
    assert.equal(body.error.reason, "BAD_LOGIN");
  }
});

test("a disabled tester can't sign in, and their token stops working", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "pw");
  const { body } = await signIn(call, "alex", "pw");
  db.raw.prepare("UPDATE testers SET disabled = 1").run();
  assert.equal((await signIn(call, "alex", "pw")).res.status, 401);
  // A fresh proxy (a new isolate): no cached row.
  const fresh = setup();
  await addTester(fresh.db, "alex", "pw", { disabled: 1 });
  const res = await fresh.call(get("/yt/video/dQw4w9WgXcQ", body.token));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.reason, "LOGIN");
});

test("a password reset ends earlier sign-ins", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "pw", { gen: 2 });
  const old = await signToken("session-secret", "alex", 1);
  assert.equal((await call(get("/yt/video/dQw4w9WgXcQ", old))).status, 401);
});

test("with REQUIRE_LOGIN, nothing is answered without signing in", async () => {
  const { db, call } = setup({ requireLogin: true });
  await addTester(db, "alex", "kite-1234-moss-5678");
  const res = await call(get("/yt/video/dQw4w9WgXcQ"));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.reason, "LOGIN");

  const { body } = await signIn(call);
  assert.equal(
    (await call(get("/yt/video/dQw4w9WgXcQ", body.token))).status,
    200,
  );
});

test("without REQUIRE_LOGIN, older app versions still work", async () => {
  const { call, limits } = setup();
  assert.equal((await call(get("/yt/video/dQw4w9WgXcQ"))).status, 200);
  assert.deepEqual(limits, ["1.2.3.4"]); // limited by address
});

test("each tester's requests are counted per day by kind, and limited per tester", async () => {
  const { db, call, limits } = setup();
  await addTester(db, "alex", "kite-1234-moss-5678");
  const { body } = await signIn(call);
  await call(get("/yt/video/dQw4w9WgXcQ", body.token));
  await call(get("/yt/comments/dQw4w9WgXcQ", body.token));
  await call(get("/yt/search?q=boiler+room", body.token));
  const rows = db.raw
    .prepare("SELECT day, kind, count FROM usage ORDER BY kind")
    .all();
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { day: "2026-12-26", kind: "yt-comments", count: 1 },
      { day: "2026-12-26", kind: "yt-search", count: 1 },
      { day: "2026-12-26", kind: "yt-video", count: 1 },
    ],
  );
  assert.ok(limits.every((k) => k === "tester:alex"));
});

test("a signed-in tester can send a report with logs", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "kite-1234-moss-5678");
  const { body } = await signIn(call);

  const res = await call(
    post(
      "/report",
      { problem: "soulseek", note: "won't start", logs: "x".repeat(500_000) },
      body.token,
    ),
  );
  assert.equal(res.status, 200);
  const row = db.raw.prepare("SELECT * FROM reports").get();
  assert.equal(row.username, "alex");
  assert.equal(row.problem, "soulseek");
  assert.equal(row.client, "dj-agent-test/0.8.0 (win32)");
  assert.equal(row.logs.length, 400_000); // the end of the logs is kept

  assert.equal((await call(post("/report", { problem: "x" }))).status, 401);
  assert.equal(
    (await call(post("/report", "x".repeat(700_000), body.token))).status,
    413,
  );
});

test("reports are limited per day", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "kite-1234-moss-5678");
  const { body } = await signIn(call);
  for (let i = 0; i < 20; i++) {
    assert.equal(
      (await call(post("/report", { problem: "p" }, body.token))).status,
      200,
    );
  }
  const res = await call(post("/report", { problem: "p" }, body.token));
  assert.equal(res.status, 429);
});

const as = (client, path, init = {}) =>
  new Request(`https://proxy.example${path}`, {
    ...init,
    headers: {
      "X-DJ-Agent-Client": client,
      "CF-Connecting-IP": "1.2.3.4",
      ...init.headers,
    },
  });

test("with MIN_VERSION, older app versions are told to update", async () => {
  const { db, call } = setup({ minVersion: "0.8.1" });
  await addTester(db, "alex", "kite-1234-moss-5678");
  // Before 0.8 the app sent "dj-agent-test/0.4 (+…)" whatever its version.
  for (const client of [
    "dj-agent-test/0.4 (+https://example)",
    "dj-agent-test/0.8.0 (win32)",
  ]) {
    for (const req of [
      as(client, "/yt/video/dQw4w9WgXcQ"),
      as(client, "/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "alex",
          password: "kite-1234-moss-5678",
        }),
      }),
      as(client, "/report", { method: "POST", body: "{}" }),
    ]) {
      const res = await call(req);
      assert.equal(res.status, 426, `${client} ${req.url}`);
      const body = await res.json();
      assert.equal(body.error.reason, "UPGRADE");
      assert.equal(body.error.min_version, "0.8.1");
    }
  }
  for (const client of [
    "dj-agent-test/0.8.1 (darwin)",
    "dj-agent-test/0.10.0 (win32)",
    "dj-agent-test/dev (darwin)",
  ]) {
    assert.equal(
      (await call(as(client, "/yt/video/dQw4w9WgXcQ"))).status,
      200,
      client,
    );
  }
});

test("the app can ask which version is the oldest still answered", async () => {
  assert.deepEqual(
    await (
      await setup({ minVersion: "0.8.1" }).call(as("x", "/version"))
    ).json(),
    {
      min_version: "0.8.1",
    },
  );
  assert.deepEqual(
    await (
      await setup().call(new Request("https://proxy.example/version"))
    ).json(),
    {
      min_version: null,
    },
  );
});

const put = (path, body, token) =>
  new Request(`https://proxy.example${path}`, {
    method: "PUT",
    headers: {
      ...CLIENT,
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

const LINK = {
  uri: "deezer:track:123",
  artist: "Fred again..",
  title: "Delilah",
  version: "",
  name: "Delilah (pull me out of this)",
  url: "https://www.deezer.com/track/123",
  image: "https://cdn-images.dzcdn.net/images/cover/x/500x500.jpg",
  album: "Actual Life 3",
  extra: "dropped",
};

test("testers share a set's tracklist; others see it newest first, without names", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "pw-a");
  await addTester(db, "sam", "pw-s");
  const alex = (await signIn(call, "alex", "pw-a")).body.token;
  const sam = (await signIn(call, "sam", "pw-s")).body.token;

  const path = "/tracklists/youtube/dQw4w9WgXcQ";
  let res = await call(
    put(path, { text: "A - One\nID - ID", links: { "id - id#1": LINK } }, alex),
  );
  assert.equal(res.status, 200);
  db.raw
    .prepare("UPDATE tracklists SET updated_at = '2026-12-25T00:00:00Z'")
    .run();
  assert.equal(
    (await call(put(path, { text: "A - One\nB - Two", links: {} }, sam)))
      .status,
    200,
  );

  const got = await (await call(get(path, alex))).json();
  assert.deepEqual(
    got.tracklists.map((t) => [t.text, t.mine]),
    [
      ["A - One\nB - Two", false],
      ["A - One\nID - ID", true],
    ],
  );
  assert.ok(
    !JSON.stringify(got).includes("sam") &&
      !JSON.stringify(got).includes("alex"),
  );
  const link = got.tracklists[1].links["id - id#1"];
  assert.equal(link.uri, "deezer:track:123");
  assert.equal(link.extra, undefined);

  // An edit replaces that tester's earlier one; an empty one takes it back.
  await call(put(path, { text: "A - One", links: {} }, alex));
  assert.equal(
    db.raw.prepare("SELECT COUNT(*) AS n FROM tracklists").get().n,
    2,
  );
  await call(put(path, { text: "", links: {} }, alex));
  assert.equal(
    db.raw.prepare("SELECT COUNT(*) AS n FROM tracklists").get().n,
    1,
  );

  // SoundCloud sets are user/track paths.
  assert.equal(
    (
      await call(
        put("/tracklists/soundcloud/some-dj/live-at-x", { text: "A - B" }, sam),
      )
    ).status,
    200,
  );
  // Apple Music albums are their numeric ids.
  assert.equal(
    (await call(put("/tracklists/apple/6818344209", { text: "A - B" }, sam)))
      .status,
    200,
  );
  assert.equal(
    (await call(put("/tracklists/apple/not-an-id", { text: "A - B" }, sam)))
      .status,
    405, // not a tracklist route: only GET is allowed
  );
  const usage = db.raw
    .prepare(
      "SELECT kind, SUM(count) AS n FROM usage WHERE kind LIKE 'tl-%' GROUP BY kind",
    )
    .all();
  assert.deepEqual(
    usage.map((r) => [r.kind, r.n]),
    [
      ["tl-get", 1],
      ["tl-share", 6],
    ],
  );
});

test("shared tracklists need a sign-in, and bad ones are refused", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "pw-a");
  const token = (await signIn(call, "alex", "pw-a")).body.token;
  assert.equal(
    (await call(get("/tracklists/youtube/dQw4w9WgXcQ"))).status,
    401,
  );
  assert.equal((await call(get("/tracklists/youtube/not-an-id"))).status, 404);
  assert.equal(
    (await call(get("/tracklists/spotify/dQw4w9WgXcQ", token))).status,
    404,
  );
  const path = "/tracklists/youtube/dQw4w9WgXcQ";
  assert.equal(
    (await call(put(path, { text: "x".repeat(100_001) }, token))).status,
    413,
  );
  assert.equal((await call(put(path, { text: 5 }, token))).status, 400);
  // A link that isn't a catalogue track is dropped, not stored.
  await call(
    put(
      path,
      {
        text: "A - B",
        links: { k: { ...LINK, uri: "javascript:alert(1)" }, j: LINK },
      },
      token,
    ),
  );
  const row = db.raw.prepare("SELECT links FROM tracklists").get();
  assert.deepEqual(Object.keys(JSON.parse(row.links)), ["j"]);
});

const postAs = (path, body, token) =>
  new Request(`https://proxy.example${path}`, {
    method: "POST",
    headers: {
      ...CLIENT,
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

test("matches are kept for everyone; a tester's link beats an automatic one", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "pw-a");
  const token = (await signIn(call, "alex", "pw-a")).body.token;

  let res = await call(
    postAs(
      "/matches",
      { matches: { "a one": LINK, "b two": null, bad: { uri: "x" } } },
      token,
    ),
  );
  assert.equal(res.status, 200);
  res = await call(
    postAs(
      "/matches/lookup",
      { keys: ["a one", "b two", "c three", "bad"] },
      token,
    ),
  );
  const { matches } = await res.json();
  assert.equal(matches["a one"].uri, "deezer:track:123");
  assert.equal(matches["b two"], null); // known: nothing exact
  assert.ok(!("c three" in matches)); // never looked up
  assert.ok(!("bad" in matches));

  // A tester's own link (shared with a tracklist) is kept over automatic ones.
  const theirs = { ...LINK, uri: "deezer:track:999" };
  await call(
    put(
      "/tracklists/youtube/dQw4w9WgXcQ",
      { text: "A - One", links: { "a one": theirs, "id - id#60": LINK } },
      token,
    ),
  );
  await call(postAs("/matches", { matches: { "a one": LINK } }, token));
  const after = (
    await (
      await call(
        postAs("/matches/lookup", { keys: ["a one", "id - id#60"] }, token),
      )
    ).json()
  ).matches;
  assert.equal(after["a one"].uri, "deezer:track:999");
  assert.ok(!("id - id#60" in after)); // an ID's link belongs to its set, not everywhere

  // A "nothing exact" goes stale after a while, so it's looked up again.
  db.raw
    .prepare(
      "UPDATE matches SET updated_at = '2026-11-01T00:00:00Z' WHERE key = 'b two'",
    )
    .run();
  const later = (
    await (
      await call(postAs("/matches/lookup", { keys: ["b two"] }, token))
    ).json()
  ).matches;
  assert.ok(!("b two" in later));
});

test("matches need a sign-in and are limited in size", async () => {
  const { db, call } = setup();
  await addTester(db, "alex", "pw-a");
  const token = (await signIn(call, "alex", "pw-a")).body.token;
  assert.equal(
    (await call(post("/matches/lookup", { keys: ["a"] }))).status,
    401,
  );
  const many = Object.fromEntries(
    Array.from({ length: 201 }, (_, i) => [`k${i}`, null]),
  );
  assert.equal(
    (await call(postAs("/matches", { matches: many }, token))).status,
    413,
  );
  const keys = Array.from({ length: 201 }, (_, i) => `k${i}`);
  assert.equal(
    (await call(postAs("/matches/lookup", { keys }, token))).status,
    413,
  );
});
