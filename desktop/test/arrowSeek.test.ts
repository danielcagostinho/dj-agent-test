import assert from "node:assert/strict";
import { test } from "node:test";
import { arrowSeek } from "../src/features/sets/arrowSeek.ts";

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

test("left and right move 5 seconds, like YouTube's own keys", () => {
  assert.equal(arrowSeek(key("ArrowRight"), 60, 3600), 65);
  assert.equal(arrowSeek(key("ArrowLeft"), 60, 3600), 55);
});

test("it stays inside the set", () => {
  assert.equal(arrowSeek(key("ArrowLeft"), 2, 3600), 0);
  assert.equal(arrowSeek(key("ArrowRight"), 3598, 3600), 3600);
  // Length not known yet: forward isn't capped.
  assert.equal(arrowSeek(key("ArrowRight"), 10, 0), 15);
});

test("other keys and modified arrows are left alone", () => {
  assert.equal(arrowSeek(key("ArrowUp"), 60, 3600), null);
  assert.equal(arrowSeek(key("a"), 60, 3600), null);
  assert.equal(arrowSeek(key("ArrowRight", { metaKey: true }), 60, 3600), null);
  assert.equal(arrowSeek(key("ArrowLeft", { altKey: true }), 60, 3600), null);
  assert.equal(arrowSeek(key("ArrowLeft", { shiftKey: true }), 60, 3600), null);
});
