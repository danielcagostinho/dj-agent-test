import {
  Ban,
  Check,
  Download,
  ExternalLink,
  Eye,
  Loader2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ShareBanner } from "@/features/soulseek/Soulseek";
import { withoutAcapella } from "@/features/soulseek/acapella";
import { Button } from "@/components/ui/button";
import {
  type DownloadWant,
  type SoulseekResult,
  openDownloads,
  openSoulseek,
  soulseekApi,
} from "@/features/soulseek/api";
import {
  ProgressBar,
  progressText,
  transferOf,
  useTransferList,
} from "@/features/soulseek/transfers";
import { cn } from "@/lib/utils";
import { ago } from "@/lib/time";
import { Dialog } from "@/components/ui/dialog";
import { tagClass } from "@/components/ui/tag";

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
  want: asked,
  watched: initiallyWatched = false,
  onWatchChange,
  onPick,
  chosen,
  onClose,
}: {
  want: DownloadWant;
  /** Choosing a file for "Download set" instead of downloading it here:
   *  each result offers "Use this", which hands it back and closes. */
  onPick?: (r: SoulseekResult) => void;
  /** The file chosen so far (marked "Chosen"). */
  chosen?: { username: string; filename: string } | null;
  /** Whether this wish is watched (checked on Soulseek daily). */
  watched?: boolean;
  onWatchChange?: () => void;
  onClose: () => void;
}) {
  const transfers = useTransferList();
  // Nobody has the acapella: look for its original instead (said so above
  // the results; downloading it doesn't count as the wish).
  const [instead, setInstead] = useState(false);
  const original = useMemo(
    () => withoutAcapella(asked),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asked.artist, asked.title, asked.version],
  );
  const want: DownloadWant = useMemo(
    () => (instead && original ? { ...asked, ...original } : asked),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [instead, original, asked.artist, asked.title, asked.version, asked.uri],
  );
  const [watched, setWatched] = useState(initiallyWatched);
  // The wish it is: known, or made when Watch adds it to the wishlist.
  const [wishUri, setWishUri] = useState(asked.uri);
  const [addedToWishlist, setAddedToWishlist] = useState(false);
  async function toggleWatch() {
    const next = !watched;
    setWatched(next);
    try {
      if (!wishUri) {
        // Not on the wishlist yet: Watch adds it there, then watches it.
        const r = await soulseekApi.watchTrack(asked);
        setWishUri(r.uri);
        setAddedToWishlist(true);
      } else {
        await soulseekApi.watch(wishUri, next);
      }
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

  // When the results shown are from an earlier search (kept an hour).
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  // Bumped by Search again: skips the kept results.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const signal = { cancelled: false, finish: false };
    // Start on the next tick: a run torn down straight away (React's dev
    // double-mount) never reaches slskd, which refuses a second search for
    // the same words while one is running. A search from the last hour is
    // shown as it is; else quick results first, then a full-length search
    // (slow peers answer late) merged into them.
    const t = window.setTimeout(async () => {
      if (attempt === 0) {
        const kept = await soulseekApi.cached(want).catch(() => null);
        if (signal.cancelled) return;
        if (kept?.results) {
          if (original && !instead && !kept.results.some((r) => r.match))
            return setInstead(true);
          setResults(kept.results);
          setCachedAt(kept.at);
          return;
        }
      }
      setCachedAt(null);
      await run(QUICK_MS, signal, false);
      if (signal.cancelled) return;
      signal.finish = false;
      setMore(true);
      await run(LONG_MS, signal, true);
      if (signal.cancelled) return;
      // Both searches together, ranked by the sidecar (preferred format first).
      const all = await soulseekApi.cached(want).catch(() => null);
      if (signal.cancelled) return;
      if (original && !instead && !all?.results?.some((r) => r.match)) {
        // Searched again as the original, from the start.
        setMore(false);
        return setInstead(true);
      }
      if (all?.results) setResults(all.results);
      setMore(false);
    }, 50);
    return () => {
      window.clearTimeout(t);
      signal.cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, attempt]);

  // A stuck download this search replaces: the first file downloaded here
  // takes its place (and cancels it).
  const [replacing, setReplacing] = useState(want.replacing);
  const isStuckFile = (r: SoulseekResult) =>
    !!want.replacing &&
    r.username === want.replacing.username &&
    r.filename === want.replacing.filename;

  async function download(r: SoulseekResult) {
    const key = `${r.username}|${r.filename}`;
    setQueued((q) => ({ ...q, [key]: "busy" }));
    try {
      // For its wish (including one Watch just added).
      await soulseekApi.download(r, {
        ...want,
        uri: instead ? undefined : wishUri,
        replacing,
      });
      setReplacing(undefined);
      setQueued((q) => ({ ...q, [key]: "queued" }));
      void transfers.reload();
    } catch {
      setQueued((q) => ({ ...q, [key]: "failed" }));
    }
  }

  const started = Object.values(queued).filter((v) => v === "queued").length;
  // The downloads started here, as they come in.
  const mine = Object.entries(queued)
    .filter(([, v]) => v === "queued")
    .map(([k]) => {
      const [u, ...f] = k.split("|");
      return transferOf(transfers.items, u, f.join("|"));
    })
    .filter((t): t is NonNullable<typeof t> => !!t);
  const matches = results?.filter((r) => r.match) ?? [];
  // Not the stuck file again.
  const best = matches.find((r) => !isStuckFile(r));
  const others = results?.filter((r) => !r.match) ?? [];

  // A user just blocked from here: their files are taken off, with Undo.
  const [blockedUser, setBlockedUser] = useState<string | null>(null);
  async function blockUser(username: string) {
    try {
      await soulseekApi.block(username, true);
    } catch {
      return;
    }
    const lower = username.toLowerCase();
    setResults(
      (cur) => cur?.filter((r) => r.username.toLowerCase() !== lower) ?? cur,
    );
    setBlockedUser(username);
  }
  async function unblockUser(username: string) {
    setBlockedUser(null);
    await soulseekApi.block(username, false).catch(() => {});
    const kept = await soulseekApi.cached(want).catch(() => null);
    if (kept?.results) setResults(kept.results);
  }

  const isChosen = (r: SoulseekResult) =>
    !!chosen &&
    r.username === chosen.username &&
    r.filename === chosen.filename;
  const pick = (r: SoulseekResult) => {
    onPick?.(r);
    onClose();
  };

  const row = (r: SoulseekResult) => {
    const key = `${r.username}|${r.filename}`;
    const state = queued[key];
    const tr =
      state === "queued"
        ? transferOf(transfers.items, r.username, r.filename)
        : undefined;
    return (
      <li
        key={key}
        className="group/res flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-accent/40"
      >
        <div className="min-w-0 flex-1">
          <div className="truncate" title={r.filename}>
            {r.name}
          </div>
          <div
            className="truncate text-xs text-muted-foreground"
            title={r.filename}
          >
            {isChosen(r) && (
              <span className={tagClass("emerald", "mr-1.5")}>Chosen</span>
            )}
            {isStuckFile(r) && (
              <span
                className={tagClass("amber", "mr-1.5")}
                title="The download you're replacing"
              >
                Replacing
              </span>
            )}
            {r.earlier && (
              <span
                className={tagClass("amber", "mr-1.5")}
                title="Not in this search: found in an earlier one. They may be offline now; a download waits until they're back."
              >
                Seen earlier
              </span>
            )}
            {r.username}
            {r.folder ? ` · ${r.folder}` : ""}
          </div>
          {tr && (
            <div className="mt-1 flex items-center gap-2">
              <ProgressBar t={tr} className="flex-1" />
              <span className="w-20 shrink-0 text-[11px] tabular-nums text-sky-300">
                {progressText(tr)}
              </span>
            </div>
          )}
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
        <button
          onClick={() => void blockUser(r.username)}
          title={`Block ${r.username}: never offer their files again (unblock in Settings)`}
          aria-label={`Block ${r.username}`}
          className="flex h-8 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-accent hover:text-red-300 focus-visible:opacity-100 group-hover/res:opacity-100"
        >
          <Ban className="h-3.5 w-3.5" />
        </button>
        {onPick ? (
          <Button
            size="sm"
            variant={isChosen(r) ? "outline" : "ghost"}
            className="h-8 shrink-0"
            onClick={() => pick(r)}
            title={
              r.match
                ? "Download this file with the rest of the set"
                : "Not recognised as this track: use it anyway"
            }
          >
            {isChosen(r) ? "Chosen" : "Use this"}
          </Button>
        ) : state === "queued" ? (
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

  return (
    <Dialog
      onClose={onClose}
      className="flex h-[min(42rem,100%)] max-w-4xl flex-col overflow-hidden"
    >
      <div className="flex items-start justify-between gap-4 p-6 pb-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">
            {onPick ? "Choose a file" : "Find on Soulseek"}
          </h2>
          <p className="truncate text-sm text-muted-foreground">
            {asked.artist} – {asked.title}
            {asked.version ? ` (${asked.version})` : ""}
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
      {instead && (
        <p className="mx-6 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Nobody online has the acapella. Showing the original instead:{" "}
          {want.artist} – {want.title}
          {want.version ? ` (${want.version})` : ""}.
        </p>
      )}
      {replacing && (
        <p className="mx-6 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Replacing the download from {replacing.username}: the file you
          download here takes its place, and that one is cancelled.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto px-4 pb-2">
        {error && <p className="px-2 py-6 text-sm text-red-300">{error}</p>}
        {!results && !error && (
          <div className="flex items-center gap-3 px-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>
              Searching… {progress.responses}{" "}
              {progress.responses === 1 ? "person has" : "people have"} answered
              ({progress.files} files)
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
            {blockedUser && (
              <div className="flex items-center gap-2 px-2 pt-2 text-xs text-muted-foreground">
                Blocked {blockedUser}: their files won’t be offered again.
                <button
                  onClick={() => void unblockUser(blockedUser)}
                  className="font-medium text-sky-300 hover:text-sky-200"
                >
                  Undo
                </button>
              </div>
            )}
            {cachedAt && (
              <div className="flex items-center gap-2 px-2 pt-2 text-xs text-muted-foreground">
                Results from {ago(cachedAt)}: who's online may have changed.
                <button
                  onClick={() => {
                    setResults(null);
                    setAttempt((n) => n + 1);
                  }}
                  className="font-medium text-sky-300 hover:text-sky-200"
                >
                  Search again
                </button>
              </div>
            )}
            {best && (
              <Recommended
                r={best}
                state={queued[`${best.username}|${best.filename}`]}
                onDownload={() => void download(best)}
                onPick={onPick ? () => pick(best) : undefined}
                chosen={isChosen(best)}
              />
            )}
            <div className="px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">
              {matches.length
                ? `This track (${matches.length})`
                : more
                  ? "Nothing yet that's this exact track…"
                  : "Nobody online has this exact track in a good format right now."}
              {more && (
                <span className="ml-2 inline-flex items-center gap-1 text-sky-300">
                  <Loader2 className="h-3 w-3 animate-spin" /> Looking for more…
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
                  {showOthers ? "Hide" : "Show"} other results ({others.length})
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
          {mine.length > 0 && mine.every((t) => t.state === "arrived") ? (
            <Check className="h-4 w-4 text-emerald-300" />
          ) : (
            <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
          )}
          <div className="min-w-0 flex-1">
            <div>
              {mine.length > 0 && mine.every((t) => t.state === "arrived")
                ? "In Staging: check it in Downloads, then add it to your library."
                : `Downloading ${started === 1 ? "1 file" : `${started} files`}. It lands in Staging for you to check before it goes in your library.`}
            </div>
            {mine.map((t) => (
              <div key={t.id} className="mt-1 flex items-center gap-2">
                <span
                  className="w-48 truncate text-xs text-muted-foreground"
                  title={t.filename}
                >
                  {t.name}
                </span>
                <ProgressBar t={t} className="flex-1" />
                <span className="w-20 shrink-0 text-right text-xs tabular-nums text-sky-300">
                  {progressText(t)}
                </span>
              </div>
            ))}
          </div>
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
          {onPick
            ? "The file you choose is downloaded with the rest of the set."
            : "Downloads land in your Staging folder (just the file), to check in Downloads."}
        </p>
        <div className="flex shrink-0 gap-2">
          {addedToWishlist && (
            <span className="self-center text-xs text-sky-300">
              Added to your wishlist
            </span>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void toggleWatch()}
            aria-pressed={watched}
            className={cn(
              watched && "border-sky-500/40 text-sky-300 hover:text-sky-200",
            )}
            title={
              watched
                ? "Watching: Soulseek is checked for this song once a day. Click to stop."
                : wishUri
                  ? "Check Soulseek for this song once a day, and tell me when it's there"
                  : "Add it to your wishlist and check Soulseek for it once a day; you're told when it's there"
            }
          >
            <Eye className="h-3.5 w-3.5" /> {watched ? "Watching" : "Watch"}
          </Button>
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
    </Dialog>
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

/** Why the top result is the one to get, in a few words. */
function why(r: SoulseekResult) {
  const fmt = ["flac", "wav", "aiff", "aif"].includes(r.format)
    ? `${r.format.toUpperCase()} (lossless)`
    : `MP3 ${r.bitrate ?? ""}`.trim();
  const sending = r.free_slot
    ? `can send now at ${r.speed_kbs >= 1024 ? `${(r.speed_kbs / 1024).toFixed(1)} MB/s` : `${r.speed_kbs} KB/s`}`
    : `${r.queue} waiting ahead`;
  return `${fmt} · ${r.size_mb} MB · ${sending}`;
}

/** The best match, by the preferred format, a free slot and speed. */
function Recommended({
  r,
  state,
  onDownload,
  onPick,
  chosen,
}: {
  r: SoulseekResult;
  state?: "busy" | "queued" | "failed";
  onDownload: () => void;
  /** Choosing for "Download set": "Use this" instead of downloading. */
  onPick?: () => void;
  chosen?: boolean;
}) {
  return (
    <div className="mx-2 mt-2 flex items-center gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.07] p-3">
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
          Recommended
        </div>
        <div className="truncate text-sm font-medium" title={r.filename}>
          {r.name}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {why(r)} · {r.username}
        </div>
      </div>
      {onPick ? (
        <Button
          size="sm"
          variant={chosen ? "outline" : "default"}
          onClick={onPick}
        >
          {chosen ? <Check className="h-4 w-4" /> : null}
          {chosen ? "Chosen" : "Use this"}
        </Button>
      ) : (
        <Button
          size="sm"
          onClick={onDownload}
          disabled={state === "busy" || state === "queued"}
        >
          {state === "busy" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : state === "queued" ? (
            <Check className="h-4 w-4" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          {state === "queued"
            ? "Downloading"
            : state === "failed"
              ? "Try again"
              : "Download"}
        </Button>
      )}
    </div>
  );
}
