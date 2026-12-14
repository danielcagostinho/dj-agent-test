import { Check, Download, ExternalLink, Eye, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ShareBanner } from "@/features/soulseek/Soulseek";
import { Button } from "@/components/ui/button";
import { type DownloadWant, type SoulseekResult, openDownloads, openSoulseek, soulseekApi } from "@/features/soulseek/api";
import { useEscape } from "@/lib/useEscape";
import { cn } from "@/lib/utils";


// slskd only hands over a search's files once it has finished, and a search
// runs 15s or more. Most answers come in the first few seconds, so stop it
// early: after QUICK_MS (sooner once plenty have answered), or LONG_MS when
// the user asks to search longer.
const QUICK_MS = 4000;
const PLENTY = 40;
const LONG_MS = 15000;

/** Find a wished-for track on Soulseek, in a few seconds: the track itself
 *  first (lossless, then MP3 320; free slots and fast peers first). */
export function SoulseekSearch({
  want,
  watched: initiallyWatched = false,
  onWatchChange,
  onClose,
}: {
  want: DownloadWant;
  /** Whether this wish is watched (checked on Soulseek daily). */
  watched?: boolean;
  onWatchChange?: () => void;
  onClose: () => void;
}) {
  useEscape(onClose);
  const [watched, setWatched] = useState(initiallyWatched);
  async function toggleWatch() {
    if (!want.uri) return;
    const next = !watched;
    setWatched(next);
    try {
      await soulseekApi.watch(want.uri, next);
      onWatchChange?.();
    } catch {
      setWatched(!next);
    }
  }
  // Open Soulseek on this song: a search for it in slskd's own page.
  const [opening, setOpening] = useState(false);
  async function openInSoulseek() {
    setOpening(true);
    // slskd refuses a second search for the same words while one runs: end
    // the quick search here first.
    if (!results || more) {
      finishNow.current();
      await new Promise((r) => setTimeout(r, 1200));
    }
    try {
      const id = await soulseekApi.search(want);
      onClose();
      openSoulseek(id);
    } catch {
      onClose();
      openSoulseek();
    }
  }
  const [progress, setProgress] = useState({ responses: 0, files: 0 });
  const [results, setResults] = useState<SoulseekResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // After the quick results, a full-length search keeps looking (merged in).
  const [more, setMore] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const [queued, setQueued] = useState<
    Record<string, "busy" | "queued" | "failed">
  >({});
  const finishNow = useRef<() => void>(() => {});

  const run = useCallback(
    async (
      limit: number,
      signal: { cancelled: boolean; finish: boolean },
      merge: boolean,
    ) => {
      finishNow.current = () => {
        signal.finish = true;
      };
      if (!merge) {
        setResults(null);
        setError(null);
        setProgress({ responses: 0, files: 0 });
      }
      let id: string;
      try {
        id = await soulseekApi.search(want);
      } catch (e) {
        if (!signal.cancelled && !merge)
          setError(e instanceof Error ? e.message : String(e));
        return;
      }
      const started = Date.now();
      while (!signal.cancelled && !signal.finish) {
        await new Promise((r) => setTimeout(r, 400));
        try {
          const s = await soulseekApi.searchState(id);
          if (signal.cancelled) break;
          if (!merge) setProgress({ responses: s.responses, files: s.files });
          const elapsed = Date.now() - started;
          const plenty =
            limit === QUICK_MS && elapsed > 2000 && s.responses >= PLENTY;
          if (s.complete || elapsed >= limit || plenty) break;
        } catch {
          break;
        }
      }
      try {
        // Always stop it in slskd, even when this run was abandoned.
        const found = await soulseekApi.finish(id, want);
        if (!signal.cancelled)
          setResults((cur) =>
            merge && cur ? mergeResults(cur, found) : found,
          );
      } catch (e) {
        if (!signal.cancelled && !merge)
          setError(e instanceof Error ? e.message : String(e));
      }
    },
    [want],
  );

  useEffect(() => {
    const signal = { cancelled: false, finish: false };
    // Start on the next tick: a run torn down straight away (React's dev
    // double-mount) never reaches slskd, which refuses a second search for
    // the same words while one is running. Quick results first, then a
    // full-length search (slow peers answer late) merged into them.
    const t = window.setTimeout(async () => {
      await run(QUICK_MS, signal, false);
      if (signal.cancelled) return;
      signal.finish = false;
      setMore(true);
      await run(LONG_MS, signal, true);
      if (!signal.cancelled) setMore(false);
    }, 50);
    return () => {
      window.clearTimeout(t);
      signal.cancelled = true;
    };
  }, [run]);

  async function download(r: SoulseekResult) {
    const key = `${r.username}|${r.filename}`;
    setQueued((q) => ({ ...q, [key]: "busy" }));
    try {
      await soulseekApi.download(r, want);
      setQueued((q) => ({ ...q, [key]: "queued" }));
    } catch {
      setQueued((q) => ({ ...q, [key]: "failed" }));
    }
  }

  const started = Object.values(queued).filter((v) => v === "queued").length;
  const matches = results?.filter((r) => r.match) ?? [];
  const others = results?.filter((r) => !r.match) ?? [];

  const row = (r: SoulseekResult) => {
    const key = `${r.username}|${r.filename}`;
    const state = queued[key];
    return (
      <li
        key={key}
        className="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-accent/40"
      >
        <div className="min-w-0 flex-1">
          <div className="truncate" title={r.filename}>
            {r.name}
          </div>
          <div
            className="truncate text-xs text-muted-foreground"
            title={r.filename}
          >
            {r.earlier && (
              <span
                className="mr-1.5 rounded bg-amber-500/15 px-1 py-px text-[10px] font-medium text-amber-300"
                title="Not in this search: found in an earlier one. They may be offline now; a download waits until they're back."
              >
                Seen earlier
              </span>
            )}
            {r.username}
            {r.folder ? ` · ${r.folder}` : ""}
          </div>
        </div>
        <span
          className={cn(
            "w-20 shrink-0 text-xs uppercase",
            r.format === "mp3" ? "text-muted-foreground" : "text-emerald-300",
          )}
        >
          {r.format}
          {r.bitrate ? ` ${r.bitrate}` : ""}
        </span>
        <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {r.size_mb} MB
        </span>
        <span className="w-32 shrink-0 text-right text-xs text-muted-foreground">
          {r.free_slot ? "Free slot" : `Queue ${r.queue}`} · {r.speed_kbs} KB/s
        </span>
        {state === "queued" ? (
          <button
            className="flex h-8 w-9 shrink-0 items-center justify-center rounded-md text-emerald-300 hover:bg-accent"
            title="Downloading: see it in Downloads"
            aria-label="See it in Downloads"
            onClick={() => {
              onClose();
              openDownloads();
            }}
          >
            <Check className="h-4 w-4" />
          </button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-9 shrink-0 p-0"
            disabled={state === "busy"}
            title={
              state === "failed" ? "Couldn't start it. Try again" : "Download"
            }
            aria-label="Download"
            onClick={() => void download(r)}
          >
            {state === "busy" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download
                className={cn("h-4 w-4", state === "failed" && "text-red-300")}
              />
            )}
          </Button>
        )}
      </li>
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6 motion-safe:animate-appear"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex h-[min(42rem,100%)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 p-6 pb-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">Find on Soulseek</h2>
            <p className="truncate text-sm text-muted-foreground">
              {want.artist} – {want.title}
              {want.version ? ` (${want.version})` : ""}
            </p>
          </div>
          <button
            onClick={onClose}
            title="Close"
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <ShareBanner />
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-2">
          {error && <p className="px-2 py-6 text-sm text-red-300">{error}</p>}
          {!results && !error && (
            <div className="flex items-center gap-3 px-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>
                Searching… {progress.responses}{" "}
                {progress.responses === 1 ? "person has" : "people have"}{" "}
                answered ({progress.files} files)
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => finishNow.current()}
              >
                Show results now
              </Button>
            </div>
          )}
          {results && (
            <>
              <div className="px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">
                {matches.length
                  ? `This track (${matches.length})`
                  : more
                    ? "Nothing yet that's this exact track…"
                    : "Nobody online has this exact track in a good format right now."}
                {more && (
                  <span className="ml-2 inline-flex items-center gap-1 text-sky-300">
                    <Loader2 className="h-3 w-3 animate-spin" /> Looking for
                    more…
                  </span>
                )}
              </div>
              <ul className="space-y-0.5">{matches.map(row)}</ul>
              {others.length > 0 && (
                <>
                  <button
                    onClick={() => setShowOthers((v) => !v)}
                    className="mt-3 px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {showOthers ? "Hide" : "Show"} other results (
                    {others.length})
                  </button>
                  {showOthers && (
                    <ul className="mt-1 space-y-0.5">{others.map(row)}</ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
        {started > 0 && (
          <div className="flex items-center gap-3 border-t border-sky-500/30 bg-sky-500/10 px-6 py-2.5 text-sm">
            <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
            <span className="flex-1">
              Downloading {started === 1 ? "1 file" : `${started} files`}. It
              lands in Staging for you to check before it goes in your library.
            </span>
            <Button
              size="sm"
              onClick={() => {
                onClose();
                openDownloads();
              }}
            >
              See in Downloads
            </Button>
          </div>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-border px-6 py-3">
          <p className="text-xs text-muted-foreground">
            Downloads land in your Staging folder (just the file), to check in
            Downloads.
          </p>
          <div className="flex shrink-0 gap-2">
            {want.uri && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void toggleWatch()}
                aria-pressed={watched}
                className={cn(
                  watched &&
                    "border-sky-500/40 text-sky-300 hover:text-sky-200",
                )}
                title={
                  watched
                    ? "Watching: Soulseek is checked for this song once a day. Click to stop."
                    : "Check Soulseek for this song once a day, and tell me when it's there"
                }
              >
                <Eye className="h-3.5 w-3.5" /> {watched ? "Watching" : "Watch"}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={opening}
              onClick={() => void openInSoulseek()}
              title="Search for this song in Soulseek itself: browse users, folders and every result"
            >
              {opening ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ExternalLink className="h-3.5 w-3.5" />
              )}
              Open in Soulseek
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The longer search's results merged into the quick ones: a file found again
 *  replaces its copy (live now, so no longer "seen earlier"); the track first,
 *  then files seen earlier, then everything else. */
function mergeResults(cur: SoulseekResult[], found: SoulseekResult[]) {
  const key = (r: SoulseekResult) => `${r.username}|${r.filename}`;
  const byKey = new Map(cur.map((r) => [key(r), r]));
  for (const r of found) {
    const had = byKey.get(key(r));
    if (!had || had.earlier || !r.earlier) byKey.set(key(r), r);
  }
  // As the sidecar ranks: lossless, then a free slot, then the faster peer.
  const lossless = (r: SoulseekResult) =>
    ["flac", "wav", "aiff", "aif", "alac"].includes(r.format) ? 0 : 1;
  const all = [...byKey.values()].sort(
    (a, b) =>
      lossless(a) - lossless(b) ||
      Number(b.free_slot) - Number(a.free_slot) ||
      b.speed_kbs - a.speed_kbs,
  );
  return [
    ...all.filter((r) => r.match && !r.earlier),
    ...all.filter((r) => r.match && r.earlier),
    ...all.filter((r) => !r.match),
  ];
}
