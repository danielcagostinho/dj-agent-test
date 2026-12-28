import { test } from "node:test";
import assert from "node:assert/strict";
import { withoutAcapella } from "../src/features/soulseek/acapella.ts";

const orig = (title: string, version = "") => {
  const o = withoutAcapella({ artist: "Bicep", title, version, uri: "x" });
  return o && [o.title, o.version];
};

test("an acapella's original is the track without it", () => {
  assert.deepEqual(orig("Glue", "Acapella"), ["Glue", ""]);
  assert.deepEqual(orig("Glue", "Acappella Version"), ["Glue", ""]);
  assert.deepEqual(orig("Glue", "A Cappella"), ["Glue", ""]);
  assert.deepEqual(orig("Glue", "Joseph Capriati Remix Acapella"), [
    "Glue",
    "Joseph Capriati Remix",
  ]);
  assert.deepEqual(orig("Glue", "Vocals Only"), ["Glue", ""]);
  assert.deepEqual(orig("Glue Acapella"), ["Glue", ""]);
  assert.deepEqual(orig("Glue (Acapella)"), ["Glue", ""]);
});

test("a track that isn't an acapella has no fallback", () => {
  assert.equal(orig("Glue", "Extended Mix"), null);
  assert.equal(orig("Cappella Sistina"), null);
});

test("the original isn't the wish", () => {
  const o = withoutAcapella({
    artist: "Bicep",
    title: "Glue",
    version: "Acapella",
    uri: "x",
    setId: "s",
  });
  assert.equal(o?.uri, undefined);
  assert.equal(o?.setId, "s");
});
