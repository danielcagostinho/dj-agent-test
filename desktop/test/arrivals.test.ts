import assert from "node:assert/strict";
import { test } from "node:test";
import { Arrivals } from "../src/lib/arrivals.ts";

test("the first load of a folder is the baseline: nothing is new", () => {
  const a = new Arrivals();
  assert.equal(a.note("library", ["/m/a.mp3", "/m/b.mp3"]), 0);
  assert.equal(a.isNew("library", "/m/a.mp3"), false);
});

test("tracks that appear in a later load are new", () => {
  const a = new Arrivals();
  a.note("library", ["/m/a.mp3"]);
  assert.equal(a.note("library", ["/m/a.mp3", "/m/b.mp3"]), 1);
  assert.equal(a.isNew("library", "/m/b.mp3"), true);
  assert.equal(a.isNew("library", "/m/a.mp3"), false);
});

test("new tracks stay new across later loads", () => {
  const a = new Arrivals();
  a.note("staging", ["/s/a.mp3"]);
  a.note("staging", ["/s/a.mp3", "/s/b.mp3"]);
  assert.equal(a.note("staging", ["/s/a.mp3", "/s/b.mp3"]), 0);
  assert.equal(a.isNew("staging", "/s/b.mp3"), true);
});

test("a track that leaves the folder is no longer new, nor if it returns", () => {
  const a = new Arrivals();
  a.note("staging", []);
  a.note("staging", ["/s/b.mp3"]);
  a.note("staging", []);
  assert.equal(a.isNew("staging", "/s/b.mp3"), false);
});

test("folders are tracked separately", () => {
  const a = new Arrivals();
  a.note("library", ["/x.mp3"]);
  assert.equal(a.note("staging", ["/y.mp3"]), 0);
  assert.equal(a.isNew("library", "/y.mp3"), false);
});

test("listeners hear about new arrivals", () => {
  const a = new Arrivals();
  let heard = 0;
  a.subscribe(() => heard++);
  a.note("library", ["/a.mp3"]);
  a.note("library", ["/a.mp3", "/b.mp3"]);
  assert.ok(heard >= 1);
  assert.ok(a.version > 0);
});

test("switching to a different folder starts over instead of marking it all new", () => {
  const a = new Arrivals();
  a.note("library", ["/old/a.mp3", "/old/b.mp3"]);
  assert.equal(a.note("library", ["/new/x.mp3", "/new/y.mp3"]), 0);
  assert.equal(a.isNew("library", "/new/x.mp3"), false);
  // …and new files after that are new again.
  assert.equal(
    a.note("library", ["/new/x.mp3", "/new/y.mp3", "/new/z.mp3"]),
    1,
  );
});
