import { test } from "node:test";
import assert from "node:assert/strict";
import updates from "../electron/updates.cjs";

const { versionOf, isNewer, pickInstaller, expectedSha256, findUpdate } =
  updates;

test("a release tag's version", () => {
  assert.equal(versionOf("desktop-v0.6.0"), "0.6.0");
  assert.equal(versionOf("v1.2.3"), "1.2.3");
  assert.equal(versionOf("nightly"), null);
});

test("newer compares numbers, not text", () => {
  assert.equal(isNewer("0.10.0", "0.9.9"), true);
  assert.equal(isNewer("0.6.0", "0.6.0"), false);
  assert.equal(isNewer("0.5.1", "0.6.0"), false);
  assert.equal(isNewer(null, "0.6.0"), false);
});

const assets = [
  {
    name: "dj-agent-test-0.6.0-arm64.dmg",
    browser_download_url: "https://github.com/x/dmg",
  },
  {
    name: "dj-agent-test-Setup-0.6.0.exe",
    browser_download_url: "https://github.com/x/exe",
  },
  { name: "SHA256SUMS.txt", browser_download_url: "https://github.com/x/sums" },
];

test("the installer for this platform", () => {
  assert.equal(
    pickInstaller(assets, "win32", "x64")?.name,
    "dj-agent-test-Setup-0.6.0.exe",
  );
  assert.equal(
    pickInstaller(assets, "darwin", "arm64")?.name,
    "dj-agent-test-0.6.0-arm64.dmg",
  );
  assert.equal(pickInstaller(assets, "darwin", "x64"), null); // no Intel build
  assert.equal(pickInstaller(assets, "linux", "x64"), null);
});

test("the checksum for a file, as GitHub names it", () => {
  const sums = [
    "7ed2e0eae2a6790acfe4f99689c621e1309db2a5bac60436a433880c53f273aa *dj-agent-test Setup 0.5.0.exe",
    "99ada7a6a42cb6bfe71ef3bbdaa4bf0e2a318efce7f5280178a8ff9c9c41fb06  dj-agent-test-0.5.0-arm64.dmg",
  ].join("\n");
  // GitHub turns spaces in uploaded names into dots.
  assert.equal(
    expectedSha256(sums, "dj-agent-test.Setup.0.5.0.exe"),
    "7ed2e0eae2a6790acfe4f99689c621e1309db2a5bac60436a433880c53f273aa",
  );
  assert.equal(
    expectedSha256(sums, "dj-agent-test-0.5.0-arm64.dmg"),
    "99ada7a6a42cb6bfe71ef3bbdaa4bf0e2a318efce7f5280178a8ff9c9c41fb06",
  );
  assert.equal(expectedSha256(sums, "other.exe"), null);
});

test("an update is a newer release with an installer and checksums", () => {
  const release = {
    tag_name: "desktop-v0.6.0",
    html_url: "https://github.com/x/r",
    assets,
  };
  const found = findUpdate(release, "0.5.1", "win32", "x64");
  assert.equal(found?.version, "0.6.0");
  assert.equal(found?.installer.name, "dj-agent-test-Setup-0.6.0.exe");
  assert.equal(found?.sums, "https://github.com/x/sums");

  assert.equal(findUpdate(release, "0.6.0", "win32", "x64"), null); // up to date
  assert.equal(
    findUpdate({ ...release, draft: true }, "0.5.1", "win32", "x64"),
    null,
  );
  const noSums = {
    ...release,
    assets: assets.filter((a) => a.name !== "SHA256SUMS.txt"),
  };
  assert.equal(findUpdate(noSums, "0.5.1", "win32", "x64"), null);
});

test("a download is kept only when its checksum matches", async () => {
  const { createServer } = await import("node:http");
  const { createHash } = await import("node:crypto");
  const { mkdtempSync, existsSync, readFileSync, readdirSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const body = Buffer.alloc(300_000, 7);
  const server = createServer((_req, res) => res.end(body));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}/setup.exe`;
  const dir = mkdtempSync(join(tmpdir(), "upd-"));
  try {
    const good = createHash("sha256").update(body).digest("hex");
    await updates.downloadVerified(url, good, join(dir, "ok.exe"));
    assert.deepEqual(readFileSync(join(dir, "ok.exe")), body);

    await assert.rejects(
      updates.downloadVerified(url, "0".repeat(64), join(dir, "bad.exe")),
      /checksum/,
    );
    assert.equal(existsSync(join(dir, "bad.exe")), false);
    assert.deepEqual(readdirSync(dir), ["ok.exe"]); // no .part left behind
  } finally {
    server.close();
  }
});

test("an update is required when the proxy's oldest version is newer than this one", () => {
  const { requiredUpdate } = updates;
  assert.equal(requiredUpdate({ min_version: "0.8.1" }, "0.8.0"), "0.8.1");
  assert.equal(requiredUpdate({ min_version: "0.8.1" }, "0.8.1"), null);
  assert.equal(requiredUpdate({ min_version: "0.8.1" }, "0.10.0"), null);
  assert.equal(requiredUpdate({ min_version: null }, "0.8.0"), null);
  assert.equal(requiredUpdate({ min_version: "nonsense" }, "0.8.0"), null);
  assert.equal(requiredUpdate(null, "0.8.0"), null);
});
