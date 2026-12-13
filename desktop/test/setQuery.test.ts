import assert from "node:assert/strict";
import { test } from "node:test";

import { setSearchQuery } from "../src/features/sets/setQuery.ts";

test("the event after a bar is kept", () => {
  assert.equal(setSearchQuery("ILLENIUM WE1 | Tomorrowland 2026"), "ILLENIUM Tomorrowland 2026");
  assert.equal(
    setSearchQuery("Ayybo b2b Odd Mob WE2 | Tomorrowland 2026"),
    "Ayybo b2b Odd Mob Tomorrowland 2026",
  );
  assert.equal(
    setSearchQuery("Alesso | Tomorrowland 2026 (Freedom Stage Weekend 2) [Full DJ Live Set]"),
    "Alesso Tomorrowland 2026 (Freedom Stage Weekend 2)",
  );
});

test("a date after a bar and full-set tags are dropped", () => {
  assert.equal(
    setSearchQuery("Said The Sky B2B William Black (Full Set) @ Give Thanks Festival 2026 | 11/27/26"),
    "Said The Sky B2B William Black @ Give Thanks Festival 2026",
  );
  assert.equal(setSearchQuery("DABIN LIVE @ RED ROCKS 2026 (FULL SET)"), "DABIN LIVE @ RED ROCKS 2026");
  assert.equal(
    setSearchQuery("ISOKNOCK - 4EVR FINALE AT EDC LAS VEGAS 2025 (Full Live Set)"),
    "ISOKNOCK - 4EVR FINALE AT EDC LAS VEGAS 2025",
  );
});

test("titles without noise are left alone", () => {
  assert.equal(
    setSearchQuery("John Summit - Experts Only Radio #069"),
    "John Summit - Experts Only Radio #069",
  );
  assert.equal(setSearchQuery("Bicep (Official Video)"), "Bicep");
});
