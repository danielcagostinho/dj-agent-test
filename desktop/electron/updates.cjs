// In-app updates: the newest GitHub release, its installer for this platform,
// and the checksum the release lists for it, and a download checked against it.
// main.cjs asks GitHub, and installs.
const crypto = require("node:crypto");
const fs = require("node:fs");

/** "desktop-v0.6.0" → "0.6.0" (null when the tag carries no version). */
function versionOf(tag) {
  const m = /(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? "");
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

function isNewer(candidate, current) {
  if (!candidate || !current) return false;
  const a = candidate.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/** The release asset that installs on this machine (null when there's none). */
function pickInstaller(assets, platform, arch) {
  const named = (test) =>
    assets.find((a) => test(a.name.toLowerCase())) ?? null;
  if (platform === "win32") return named((n) => n.endsWith(".exe"));
  if (platform === "darwin") return named((n) => n.endsWith(`-${arch}.dmg`));
  return null;
}

/** The sha256 SHA256SUMS.txt gives `name` (GitHub turns spaces into dots). */
function expectedSha256(sums, name) {
  const dotted = (s) => s.replace(/ /g, ".");
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && dotted(m[2]) === dotted(name)) return m[1].toLowerCase();
  }
  return null;
}

/** What to offer from GitHub's latest release, or null if nothing newer. */
function findUpdate(release, current, platform, arch) {
  if (!release || release.draft || release.prerelease) return null;
  const version = versionOf(release.tag_name);
  if (!isNewer(version, current)) return null;
  const assets = release.assets ?? [];
  const installer = pickInstaller(assets, platform, arch);
  const sums = assets.find((a) => a.name === "SHA256SUMS.txt");
  if (!installer || !sums) return null;
  return {
    version,
    installer,
    sums: sums.browser_download_url,
    page: release.html_url,
  };
}

/** Download `url` to `dest`, only if its sha256 is `sha256` (else nothing is left). */
async function downloadVerified(url, sha256, dest) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: ${res.status}`);
  const part = `${dest}.part`;
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(part);
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
    }
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }
  if (hash.digest("hex") !== sha256) {
    fs.rmSync(part, { force: true });
    throw new Error("checksum mismatch");
  }
  fs.renameSync(part, dest);
}

/** The version the proxy's GET /version says is the oldest it still answers,
 *  when this app (`current`) is older than that; else null. */
function requiredUpdate(answer, current) {
  const min = versionOf(answer?.min_version);
  return isNewer(min, current) ? min : null;
}

module.exports = {
  requiredUpdate,
  versionOf,
  isNewer,
  pickInstaller,
  expectedSha256,
  findUpdate,
  downloadVerified,
};
