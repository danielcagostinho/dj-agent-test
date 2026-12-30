// Organising saved sets without the user filing anything: who plays, which
// event, which year, read from the title the uploader gave it.

export const GROUP_BYS = ["none", "event", "artist", "year"] as const;
export const SORT_BYS = ["added", "played", "title"] as const;
export type GroupBy = (typeof GROUP_BYS)[number];
export type SortBy = (typeof SORT_BYS)[number];

interface SetLike {
  title: string;
  added_at: number;
  played_at?: number;
  position?: number;
}

// Kept in capitals when a title is written all in capitals.
const ACRONYMS = new Set([
  "EDC",
  "ADE",
  "BBC",
  "USA",
  "UK",
  "NYC",
  "LA",
  "DJ",
  "HARD",
  "EMF",
]);
const TAG = /[([](?:full|official|live set|dj set|set)[^)\]]*[)\]]/gi;
const WEEKEND = /\bW[EK]\d\b/gi;
const DATE = /^[\d\s./-]+$/;
const YEAR = /\b(20\d\d)\b/;

/** Shouting titles ("RED ROCKS") read better as "Red Rocks". */
function tidy(text: string): string {
  const t = text
    .replace(TAG, "")
    .replace(WEEKEND, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t !== t.toUpperCase() || !/[A-Z]/.test(t)) return t;
  return t
    .split(" ")
    .map((w) =>
      ACRONYMS.has(w) || !/^[A-Z]/.test(w)
        ? w
        : w[0] + w.slice(1).toLowerCase(),
    )
    .join(" ");
}

function withoutYear(text: string): string {
  // Stage and weekend details ("(Freedom Stage Weekend 2)") would split one event.
  return text
    .replace(YEAR, "")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The event or show ("Tomorrowland", "EDC Las Vegas"), or null. */
export function eventOf(title: string): string | null {
  const parts = title.split("|").map((p) => p.trim());
  const at = /@\s*(.+)$/.exec(parts[0]);
  if (at) return tidy(withoutYear(at[1])) || null;
  const bar = parts.slice(1).find((p) => p && !DATE.test(p));
  if (bar) return tidy(withoutYear(bar)) || null;
  // "… FINALE AT EDC LAS VEGAS 2025": only with a year, "at" is too common.
  const atYear = /\s+at\s+(.+?\b20\d\d)\b/i.exec(parts[0]);
  if (atYear) return tidy(withoutYear(atYear[1])) || null;
  // A radio show or podcast: "Artist - Experts Only Radio #069".
  const show = / - (.*\b(?:radio|podcast|episode|sessions?)\b.*)$/i.exec(
    parts[0],
  );
  if (show)
    return (
      tidy(show[1].replace(/\s*(?:#|ep\.?\s*|episode\s*)\d+.*$/i, "")) || null
    );
  return null;
}

/** Who plays it ("Ayybo b2b Odd Mob", "Dabin"). */
export function artistOf(title: string): string {
  const by = /\bby\s+(.+)$/i.exec(title);
  if (by && !/[@|]/.test(by[1])) return tidy(by[1]);
  const head = title
    .split(/\s*[@|]\s*|\s+-\s+/)[0]
    .replace(TAG, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+(?:live|dj set|full set)\b.*$/i, "");
  return tidy(head) || title;
}

/** The year in the title, else the year it was saved. */
export function yearOf(set: SetLike): number {
  const m = YEAR.exec(set.title);
  return m ? Number(m[1]) : new Date(set.added_at * 1000).getFullYear();
}

/** Partway through: a minute or more in (a finished set starts over at 0). */
export function inProgress(set: SetLike): boolean {
  return (set.position ?? 0) >= 60;
}

export function sortSets<T extends SetLike>(sets: T[], by: SortBy): T[] {
  const out = [...sets];
  if (by === "title")
    out.sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
    );
  else if (by === "played")
    out.sort(
      (a, b) =>
        (b.played_at ?? 0) - (a.played_at ?? 0) || b.added_at - a.added_at,
    );
  else out.sort((a, b) => b.added_at - a.added_at);
  return out;
}

export interface SetGroup<T> {
  key: string;
  label: string;
  sets: T[];
}

/** Sets in groups, keeping their order within each. Named groups A-Z (years
 * newest first), sets without one last under "Other". */
export function groupSets<T extends SetLike>(
  sets: T[],
  by: GroupBy,
): SetGroup<T>[] {
  if (by === "none") return [{ key: "all", label: "", sets }];
  const groups = new Map<string, SetGroup<T>>();
  const other: T[] = [];
  for (const s of sets) {
    const label =
      by === "event"
        ? eventOf(s.title)
        : by === "artist"
          ? artistOf(s.title)
          : String(yearOf(s));
    if (!label) {
      other.push(s);
      continue;
    }
    const key = label.toLowerCase();
    const g = groups.get(key) ?? { key, label, sets: [] };
    g.sets.push(s);
    groups.set(key, g);
  }
  const named = [...groups.values()].sort((a, b) =>
    by === "year"
      ? Number(b.label) - Number(a.label)
      : a.label.localeCompare(b.label),
  );
  return other.length
    ? [...named, { key: "other", label: "Other", sets: other }]
    : named;
}
