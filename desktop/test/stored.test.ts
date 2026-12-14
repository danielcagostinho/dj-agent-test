import assert from "node:assert/strict";
import { test } from "node:test";

import { readStored, writeStored } from "../src/lib/stored.ts";

const store = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};

test("reads what was saved, else the fallback", () => {
  const s = store({ "sets.sortBy": "title" });
  assert.equal(readStored(s, "sets.sortBy", "added"), "title");
  assert.equal(readStored(s, "sets.groupBy", "none"), "none");
});

test("a value that's no longer a choice falls back", () => {
  const s = store({ "sets.groupBy": "label" });
  assert.equal(
    readStored(s, "sets.groupBy", "none", ["none", "event", "artist", "year"]),
    "none",
  );
});

test("blocked storage doesn't throw", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  assert.equal(readStored(broken, "k", "x"), "x");
  writeStored(broken, "k", "y");
  const s = store();
  writeStored(s, "k", "y");
  assert.equal(readStored(s, "k", "x"), "y");
});
