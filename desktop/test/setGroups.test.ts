import assert from "node:assert/strict";
import { test } from "node:test";

import {
  artistOf,
  eventOf,
  groupSets,
  inProgress,
  sortSets,
  yearOf,
} from "../src/features/sets/setGroups.ts";

const T2026 = Date.UTC(2026, 5, 1) / 1000;
const mk = (title: string, extra: Record<string, unknown> = {}) => ({
  id: title,
  title,
  added_at: T2026,
  ...extra,
});

test("the event comes from after @, a bar, or 'at … year'", () => {
  assert.equal(eventOf("ILLENIUM WE1 | Tomorrowland 2026"), "Tomorrowland");
  assert.equal(
    eventOf("Alesso | Tomorrowland 2026 (Freedom Stage Weekend 2) [Full DJ Live Set]"),
    "Tomorrowland",
  );
  assert.equal(eventOf("DABIN LIVE @ RED ROCKS 2026 (FULL SET)"), "Red Rocks");
  assert.equal(eventOf("DABIN LIVE @ EDC LAS VEGAS 2026 (FULL SET)"), "EDC Las Vegas");
  assert.equal(
    eventOf("ISOKNOCK - 4EVR FINALE AT EDC LAS VEGAS 2025 (Full Live Set)"),
    "EDC Las Vegas",
  );
  assert.equal(
    eventOf("Said The Sky B2B William Black (Full Set) @ Give Thanks Festival 2026 | 11/27/26"),
    "Give Thanks Festival",
  );
  assert.equal(
    eventOf("SUBJOHNICS (John Summit B2B Subtronics) @ Experts Only Festival New York 2026"),
    "Experts Only Festival New York",
  );
  assert.equal(eventOf("John Summit - Experts Only Radio #069"), "Experts Only Radio");
  assert.equal(eventOf("TINY TEAZE GRAVEYARD MIX by TINY TEAZE"), null);
});

test("the artist is who plays it", () => {
  assert.equal(artistOf("ILLENIUM WE1 | Tomorrowland 2026"), "Illenium");
  assert.equal(artistOf("Ayybo b2b Odd Mob WE2 | Tomorrowland 2026"), "Ayybo b2b Odd Mob");
  assert.equal(artistOf("DABIN LIVE @ RED ROCKS 2026 (FULL SET)"), "Dabin");
  assert.equal(artistOf("ISOKNOCK - 4EVR FINALE AT EDC LAS VEGAS 2025"), "Isoknock");
  assert.equal(artistOf("John Summit - Experts Only Radio #069"), "John Summit");
  assert.equal(
    artistOf("SUBJOHNICS (John Summit B2B Subtronics) @ Experts Only Festival New York 2026"),
    "Subjohnics",
  );
  assert.equal(artistOf("TINY TEAZE GRAVEYARD MIX by TINY TEAZE"), "Tiny Teaze");
});

test("the year is the title's, else when it was saved", () => {
  assert.equal(yearOf(mk("X @ EDC 2025")), 2025);
  assert.equal(yearOf(mk("Some mix")), 2026);
});

test("groups: same event together, named groups A-Z, the rest last", () => {
  const sets = [
    mk("Odd Mob WE2 | Tomorrowland 2026"),
    mk("TINY TEAZE GRAVEYARD MIX by TINY TEAZE"),
    mk("DABIN LIVE @ EDC LAS VEGAS 2026 (FULL SET)"),
    mk("ILLENIUM WE1 | Tomorrowland 2026"),
    mk("ISOKNOCK - 4EVR FINALE AT EDC LAS VEGAS 2025"),
  ];
  const groups = groupSets(sets, "event");
  assert.deepEqual(
    groups.map((g) => [g.label, g.sets.length]),
    [
      ["EDC Las Vegas", 2],
      ["Tomorrowland", 2],
      ["Other", 1],
    ],
  );
  assert.deepEqual(
    groupSets(sets, "year").map((g) => g.label),
    ["2026", "2025"],
  );
  assert.deepEqual(groupSets(sets, "none").map((g) => g.sets.length), [5]);
});

test("sorting by added, played or title", () => {
  const a = mk("B set", { added_at: 3, played_at: 10 });
  const b = mk("a set", { added_at: 2 });
  const c = mk("C set", { added_at: 1, played_at: 20 });
  assert.deepEqual(sortSets([a, b, c], "added").map((s) => s.title), ["B set", "a set", "C set"]);
  assert.deepEqual(sortSets([a, b, c], "played").map((s) => s.title), ["C set", "B set", "a set"]);
  assert.deepEqual(sortSets([a, b, c], "title").map((s) => s.title), ["a set", "B set", "C set"]);
});

test("in progress: a minute or more in", () => {
  assert.equal(inProgress(mk("x", { position: 600 })), true);
  assert.equal(inProgress(mk("x", { position: 30 })), false);
  assert.equal(inProgress(mk("x")), false);
});
