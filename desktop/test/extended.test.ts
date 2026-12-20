import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extendedVersion,
  isExtended,
} from "../src/features/library/extended.ts";

test("an original cut's extended version is the Extended Mix", () => {
  assert.equal(extendedVersion(""), "Extended Mix");
  assert.equal(extendedVersion("Original Mix"), "Extended Mix");
  assert.equal(extendedVersion("Radio Edit"), "Extended Mix");
});

test("a remix's extended version keeps the remixer", () => {
  assert.equal(extendedVersion("Fisher Remix"), "Fisher Extended Remix");
  assert.equal(
    extendedVersion("Fisher Remix - Radio Edit"),
    "Fisher Extended Remix",
  );
  assert.equal(extendedVersion("Dub"), "Dub Extended");
});

test("already extended", () => {
  assert.ok(isExtended("Extended Mix"));
  assert.ok(isExtended("Fisher Extended Remix"));
  assert.ok(!isExtended("Fisher Remix"));
});
