import assert from "node:assert/strict";
import { test } from "node:test";

import { ago } from "../src/lib/time.ts";

const NOW = 1_000_000;

test("how long ago, in a few words", () => {
  assert.equal(ago(NOW - 20, NOW), "just now");
  assert.equal(ago(NOW - 5 * 60, NOW), "5 min ago");
  assert.equal(ago(NOW - 3 * 3600, NOW), "3h ago");
  assert.equal(ago(NOW - 30 * 3600, NOW), "1 day ago");
  assert.equal(ago(NOW - 4 * 86400, NOW), "4 days ago");
  assert.equal(ago(NOW + 60, NOW), "just now"); // a clock a little ahead
});
