// Watching on Soulseek: every watched wish, found yet or not, last checked,
// any download.
import { DownloadTag } from "@/features/wishlist/WishParts";
import { transferForWish, useTransferList } from "@/features/soulseek/transfers";
import { Download, Eye, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type WishItem } from "@/features/wishlist/api";
import { useEscape } from "@/lib/useEscape";

/** "3h ago", "2 days ago". */
function ago(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 36 * 3600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** Everything watched on Soulseek: found yet or not, when it was last
 *  checked, and any download started for it. */
export function WatchingReport({
  items,
  onSearch,
  onStop,
  onClose,
}: {
  items: WishItem[];
  onSearch: (i: WishItem) => void;
  onStop: (i: WishItem) => void;
  onClose: () => void;
}) {
  useEscape(onClose);
  const { items: transfers } = useTransferList();
  // Found ones first, then the longest since a check.
  const sorted = [...items].sort(
    (a, b) =>
      Number(!!b.soulseek?.found_at) - Number(!!a.soulseek?.found_at) ||
      (a.soulseek?.checked_at ?? 0) - (b.soulseek?.checked_at ?? 0),
  );
  const found = items.filter((i) => i.soulseek?.found_at).length;
  return (
    <div
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6 motion-safe:animate-appear"
    >
      <div className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl border border-border bg-card shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-border/60 p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Eye className="h-4 w-4 text-sky-300" /> Watching on Soulseek
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {items.length} {items.length === 1 ? "track" : "tracks"}, {found}{" "}
              found so far. Each is checked once a day; you’re told when one
              turns up.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {items.length === 0 && (
          <p className="p-8 text-center text-sm text-muted-foreground">
            You’re not watching anything yet. On a wishlist track, open the
            Soulseek menu and pick “Watch: check once a day”.
          </p>
        )}
        <ul className="min-h-0 flex-1 divide-y divide-border/40 overflow-auto px-2 py-1">
          {sorted.map((i) => {
            const f = i.soulseek ?? {};
            return (
              <li key={i.uri} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">
                    <span className="text-muted-foreground">{i.artist}</span> –{" "}
                    {i.title}
                    {i.version && (
                      <span className="text-muted-foreground"> ({i.version})</span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {f.checked_at
                      ? `Checked ${ago(f.checked_at)}`
                      : "Waiting for its first check"}
                  </div>
                </div>
                {transferForWish(transfers, i.uri) ? (
                  <DownloadTag t={transferForWish(transfers, i.uri)!} />
                ) : f.found_at ? (
                  <span
                    title={`First found ${ago(f.found_at)}`}
                    className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
                  >
                    {f.count
                      ? `Found${f.best ? ` · ${f.best}` : ""} · ${f.count} ${f.count === 1 ? "file" : "files"}`
                      : "Found before · offline at the last check"}
                  </span>
                ) : (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    Not found yet
                  </span>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onSearch(i)}
                  title="Search Soulseek for it now"
                >
                  <Download className="h-3.5 w-3.5" /> Search
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onStop(i)}
                  title="Stop watching this track"
                  className="text-muted-foreground"
                >
                  Stop
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
