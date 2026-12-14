/** How long ago a time (in seconds) was, in a few words: "just now",
 *  "5 min ago", "3h ago", "1 day ago", "4 days ago". */
export function ago(seconds: number, now = Date.now() / 1000): string {
  const m = Math.floor(Math.max(0, now - seconds) / 60);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}
