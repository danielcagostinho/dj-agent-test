// The app's Soulseek downloads, shared with every page that starts or shows
// one (the hook polls once, in App), and a progress bar to draw them with.
import { createContext, useContext } from "react";
import type { Transfer } from "@/features/soulseek/api";
import type { Transfers } from "@/features/soulseek/useTransfers";
import { cn } from "@/lib/utils";
import { tagClass } from "@/components/ui/tag";

export const TransfersContext = createContext<Transfers | null>(null);

/** The downloads (empty outside the provider, e.g. in a mock page). */
export function useTransferList(): Transfers {
  return (
    useContext(TransfersContext) ?? {
      items: [],
      active: 0,
      waiting: 0,
      reload: async () => {},
    }
  );
}

/** The newest download of this peer's file. */
export function transferOf(
  items: Transfer[],
  username: string,
  filename: string,
) {
  return items.find((t) => t.username === username && t.filename === filename);
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The newest download started for this wish, while it has something to
 *  say (not once it's gone from Staging or into the library, when the wish's
 *  own tags take over). */
export function transferForWish(items: Transfer[], uri: string) {
  const t = items.find((x) => x.uri === uri);
  return t && !["gone", "approved", "unknown"].includes(t.state)
    ? t
    : undefined;
}

/** The newest download started for this track. */
export function transferFor(
  items: Transfer[],
  track: { artist: string; title: string; version?: string | null },
) {
  return items.find(
    (t) =>
      norm(t.artist) === norm(track.artist) &&
      norm(t.title) === norm(track.title) &&
      norm(t.version) === norm(track.version ?? ""),
  );
}

export const inFlight = (t?: Transfer) =>
  !!t && ["queued", "downloading", "done"].includes(t.state);

/** A thin bar: the percent while downloading, a pulse while queued or
 *  being moved into Staging. */
export function ProgressBar({
  t,
  className,
}: {
  t: Transfer;
  className?: string;
}) {
  // Finished (moving in, in Staging, in the library): full and green.
  const finished = ["done", "arrived", "approved"].includes(t.state);
  const pct = finished ? 100 : t.state === "downloading" ? (t.percent ?? 0) : 0;
  return (
    <div
      className={cn("h-1 overflow-hidden rounded-full bg-accent", className)}
    >
      <div
        // Waiting and coming in are different elements, so the bar never
        // slides from the waiting pulse's width to the real share.
        key={t.state === "queued" ? "waiting" : "progress"}
        className={cn(
          "h-full rounded-full transition-[width] duration-700",
          t.state === "queued"
            ? "w-1/5 animate-pulse bg-muted-foreground/50"
            : finished
              ? "bg-emerald-400"
              : "bg-sky-400",
        )}
        style={t.state === "queued" ? undefined : { width: `${pct}%` }}
      />
    </div>
  );
}

/** What the download's at, in a word or two. */
export function progressText(t: Transfer) {
  return t.state === "queued"
    ? "Queued"
    : t.state === "downloading"
      ? `${t.percent ?? 0}%`
      : t.state === "done"
        ? "Moving in…"
        : t.state === "arrived"
          ? "In Staging"
          : t.state === "approved"
            ? "In library"
            : t.state === "failed"
              ? "Failed"
              : "";
}

/** A tag that fills as the download comes in; opens Downloads. */
export function DownloadChip({
  t,
  onOpen,
}: {
  t: Transfer;
  onOpen: () => void;
}) {
  const pct =
    t.state === "downloading"
      ? (t.percent ?? 0)
      : t.state === "queued"
        ? 0
        : 100;
  const done = t.state === "arrived";
  return (
    <button
      onClick={(e) => {
        e.stopPropagation(); // not the row's own click
        onOpen();
      }}
      title={
        done
          ? "Downloaded into Staging: check it in Downloads"
          : `Downloading ${t.name} from ${t.username}: see it in Downloads`
      }
      className={cn(
        tagClass("sky", "relative overflow-hidden tabular-nums"),
        done
          ? "bg-emerald-500/20 text-emerald-300"
          : "bg-sky-500/10 text-sky-300",
      )}
    >
      {!done && (
        <span
          key={t.state === "queued" ? "waiting" : "progress"}
          aria-hidden
          className={cn(
            "absolute inset-y-0 left-0 bg-sky-500/30 transition-[width] duration-700",
            t.state !== "downloading" && "animate-pulse",
          )}
          style={{ width: `${t.state === "queued" ? 20 : pct}%` }}
        />
      )}
      <span className="relative">
        {done
          ? "In Staging"
          : t.state === "queued"
            ? "Queued"
            : `Downloading ${progressText(t)}`}
      </span>
    </button>
  );
}
