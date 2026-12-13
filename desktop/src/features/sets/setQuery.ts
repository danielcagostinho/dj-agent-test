// What to search 1001Tracklists for, from a saved set's title. The site needs
// every word to match, so drop what its titles never have: "(Full Set)"-style
// tags, weekend codes (WE1) and a trailing date. Keep the event after a bar
// ("Artist | Tomorrowland 2026"): it's what tells one set from another.
const TAG = /[([](?:full|official|live set|dj set)[^)\]]*[)\]]/gi;
const WEEKEND = /\bW[EK]\d\b/gi;
const DATE = /^[\d\s./-]+$/;

export function setSearchQuery(title: string): string {
  return title
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part && !DATE.test(part))
    .join(" ")
    .replace(TAG, "")
    .replace(WEEKEND, "")
    .replace(/\s+/g, " ")
    .trim();
}
