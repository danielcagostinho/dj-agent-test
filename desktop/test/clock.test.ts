import assert from "node:assert/strict";
import { test } from "node:test";

import { clock } from "../src/lib/clock.ts";

test("minutes and seconds", () => assert.equal(clock(754), "12:34"));
test("hours once past an hour", () => assert.equal(clock(3723), "1:02:03"));
test("unknown lengths read as zero", () => {
  assert.equal(clock(NaN), "0:00");
  assert.equal(clock(Infinity), "0:00");
  assert.equal(clock(-5), "0:00");
});
