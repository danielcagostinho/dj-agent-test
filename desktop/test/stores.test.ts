import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appleSearchUrl,
  beatportUrl,
  storeCountry,
  storeQuery,
} from "../src/features/stores/links.ts";

test("the query leaves off an original mix", () => {
  assert.equal(storeQuery({ artist: "Mau P", title: "Neck", version: "Original Mix" }), "Mau P Neck");
  assert.equal(
    storeQuery({ artist: "Mau P", title: "Neck", version: "Extended Mix" }),
    "Mau P Neck Extended Mix",
  );
  assert.equal(storeQuery({ artist: "Mau P", title: "Neck", version: null }), "Mau P Neck");
});

test("Beatport searches its tracks", () => {
  const u = new URL(beatportUrl({ artist: "Mau P", title: "Neck & Co", version: "Extended Mix" }));
  assert.equal(u.host, "www.beatport.com");
  assert.equal(u.pathname, "/search/tracks");
  assert.equal(u.searchParams.get("q"), "Mau P Neck & Co Extended Mix");
});

test("Apple's search is in the store's country", () => {
  const u = new URL(appleSearchUrl({ artist: "Mau P", title: "Neck" }, "CA"));
  assert.equal(u.pathname, "/ca/search");
  assert.equal(u.searchParams.get("term"), "Mau P Neck");
});

test("the store country comes from the locale", () => {
  assert.equal(storeCountry("en-CA"), "CA");
  assert.equal(storeCountry("pt_br"), "BR");
  assert.equal(storeCountry("en"), "US");
  assert.equal(storeCountry(undefined), "US");
});
