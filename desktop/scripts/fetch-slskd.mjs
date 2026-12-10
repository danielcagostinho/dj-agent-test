// Fetch the slskd release the app bundles (Soulseek, run by the app itself),
// for this machine's platform, into vendor/slskd/current. Pinned version and
// sha256 from slskd's official GitHub release; refuses anything else.
// slskd is AGPL-3.0 (https://github.com/slskd/slskd): shipped unmodified,
// with its licence, and talked to only over its HTTP API.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.26.2";
const BUILDS = {
  "darwin-arm64": [
    "osx-arm64",
    "18d3ebf7760cd93296b61f640c87b383b41a142cd445a04a633d3b596313ef85",
  ],
  "darwin-x64": [
    "osx-x64",
    "1df5c0cbe3b44dd6fae78f2461b5dd3353930a3c5b4128a8309d63b6bd435d95",
  ],
  "win32-x64": [
    "win-x64",
    "ffe186ecbedce15bf19b6a690c6213c669f34acc793ef53aa92390a5cd9c48f0",
  ],
};

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "vendor", "slskd", "current");
const key = `${process.platform}-${process.arch}`;
const build = BUILDS[key];
if (!build) {
  console.error(`no slskd build pinned for ${key}`);
  process.exit(1);
}
const [target, sha256] = build;
const stamp = join(out, ".version");
if (
  existsSync(stamp) &&
  readFileSync(stamp, "utf8") === `${VERSION} ${target}`
) {
  console.log(`slskd ${VERSION} (${target}) already in ${out}`);
  process.exit(0);
}

const name = `slskd-${VERSION}-${target}.zip`;
const url = `https://github.com/slskd/slskd/releases/download/${VERSION}/${name}`;
console.log(`downloading ${url}`);
const res = await fetch(url);
if (!res.ok) throw new Error(`download failed: ${res.status}`);
const zip = Buffer.from(await res.arrayBuffer());
const got = createHash("sha256").update(zip).digest("hex");
if (got !== sha256) throw new Error(`checksum mismatch for ${name}: ${got}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const zipPath = join(out, "..", name);
writeFileSync(zipPath, zip);
// bsdtar reads zips on macOS and Windows 10+.
execFileSync("tar", ["-xf", zipPath, "-C", out]);
rmSync(zipPath);
writeFileSync(stamp, `${VERSION} ${target}`);
console.log(`slskd ${VERSION} (${target}) → ${out}`);
