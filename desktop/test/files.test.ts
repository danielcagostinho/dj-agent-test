import assert from "node:assert/strict";
import { test } from "node:test";

import { baseName, extOf, trackFileName } from "../src/lib/files.ts";

test("names and extensions from either kind of path", () => {
  assert.equal(baseName("/staging/Bicep - Glue.flac"), "Bicep - Glue.flac");
  assert.equal(baseName("Music\\Bicep\\Glue.MP3"), "Glue.MP3");
  assert.equal(extOf("Music\\Bicep\\Glue.MP3"), "mp3");
  assert.equal(extOf("/a.b/README"), "");
});

test("the library's file name, with the version only when there is one", () => {
  assert.equal(
    trackFileName({ artist: " Bicep", title: "Glue ", version: "" }, "flac"),
    "Bicep - Glue.flac",
  );
  assert.equal(
    trackFileName({ artist: "Bicep", title: "Glue", version: "Extended Mix" }, "wav"),
    "Bicep - Glue (Extended Mix).wav",
  );
});
