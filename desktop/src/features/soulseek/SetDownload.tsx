// "Download set": the best Soulseek file for each of a set's missing tracks,
// found in the background by the sidecar (dj_agent/soulseek_batch.py). Every
// track with a file is ticked; the user unticks what they don't want, or
// chooses another file for a track in the one-track search, then downloads the
// ticked ones in one go (into Staging, followed in the Downloads panel).
import { Loader2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { tagClass } from "@/components/ui/tag";
import { ShareBanner } from "@/features/soulseek/Soulseek";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { withoutAcapella } from "@/features/soulseek/acapella";
import {
  type DownloadWant,
  type SetSearchTrack,
  type SoulseekResult,
  openDownloads,
  soulseekApi,
} from "@/features/soulseek/api";
import {
  DownloadChip,
  transferOf,
  useTransferList,
} from "@/features/soulseek/transfers";
import { usePolling } from "@/lib/usePolling";
import { cn } from "@/lib/utils";

/** A track to get: its number in the set, and its wish if on the wishlist. */
export interface SetDownloadTrack {
  n: number;
  artist: string;
  title: string;
  version: string;
  uri?: string;
}

export function SetDownload({
  tracks,
  leftOut,
  setId,
  setTitle,
  onClose,
}: {
  tracks: SetDownloadTrack[];
  /** Why the set's other tracks aren't here, e.g. "9 in your library". */
  leftOut: string[];
  setId?: string;
  setTitle: string;
  onClose: () => void;
}) {
  const transfers = useTransferList();
  const [jobId, setJobId] = useState<string | null>(null);
  const [found, setFound] = useState<SetSearchTrack[]>(() =>
    tracks.map(() => ({ state: "waiting" })),
  );
  const [searching, setSearching] = useState(true);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Files the user chose instead of the best one, by track.
  const [chosen, setChosen] = useState<Record<number, SoulseekResult>>({});
  // Tracks the user unticked.
  const [skipped, setSkipped] = useState<Set<number>>(() => new Set());
  // Downloads started from here, by track: the file, and how it went.
  const [sent, setSent] = useState<
    Record<number, { file: SoulseekResult; ok: boolean }>
  >({});
  const [sending, setSending] = useState(false);
  const [changing, setChanging] = useState<number | null>(null);

  // Start the search once (on the next tick, so React's dev double-mount
  // doesn't start two), and stop it if the window closes before it's done.
  useEffect(() => {
    let id: string | null = null;
    let cancelled = false;
    const t = window.setTimeout(() => {
      soulseekApi
        .setSearch(tracks)
        .then((got) => {
          id = got;
          if (cancelled) void soulseekApi.stopSetSearch(got).catch(() => {});
          else setJobId(got);
        })
        .catch((e) => {
          setError(e instanceof Error ? e.message : String(e));
          setSearching(false);
        });
    }, 50);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      if (id) void soulseekApi.stopSetSearch(id).catch(() => {});
    };
    // The tracks are fixed for this dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  usePolling(
    async () => {
      if (!jobId) return;
      try {
        const s = await soulseekApi.setSearchState(jobId);
        setFound(s.tracks);
        setPaused(!!s.paused && !s.done);
        if (s.done) {
          setSearching(false);
          return false;
        }
      } catch {
        setSearching(false);
        return false;
      }
    },
    1000,
    { active: !!jobId && searching, immediate: true },
  );

  const pickOf = (i: number): SoulseekResult | null =>
    chosen[i] ?? found[i]?.best ?? null;
  const ticked = (i: number) => !!pickOf(i) && !skipped.has(i);
  const toSend = tracks
    .map((_, i) => i)
    .filter((i) => ticked(i) && !sent[i]?.ok);
  const pickable = tracks.map((_, i) => i).filter((i) => !!pickOf(i));
  const allTicked = pickable.length > 0 && pickable.every((i) => ticked(i));

  const counts = useMemo(() => {
    const done = found.filter((f) =>
      ["done", "failed", "cancelled"].includes(f.state),
    ).length;
    const missing = found.filter(
      (f, i) => f.state === "done" && !f.best && !chosen[i],
    ).length;
    return { done, missing };
  }, [found, chosen]);

  function toggle(i: number, on: boolean) {
    setSkipped((cur) => {
      const next = new Set(cur);
      if (on) next.delete(i);
      else next.add(i);
      return next;
    });
  }

  async function downloadTicked() {
    setSending(true);
    for (const i of toSend) {
      const file = pickOf(i)!;
      const t = tracks[i];
      const asked: DownloadWant = {
        artist: t.artist,
        title: t.title,
        version: t.version,
        uri: t.uri,
        setId,
      };
      // The original of an acapella nobody had: under its own name.
      const want =
        (!chosen[i] && found[i]?.instead === "original"
          ? withoutAcapella(asked)
          : null) ?? asked;
      try {
        await soulseekApi.download(file, want);
        setSent((s) => ({ ...s, [i]: { file, ok: true } }));
      } catch {
        setSent((s) => ({ ...s, [i]: { file, ok: false } }));
      }
    }
    setSending(false);
    void transfers.reload();
  }

  const sentCount = Object.values(sent).filter((s) => s.ok).length;
  const changingTrack = changing === null ? null : tracks[changing];

  return (
    <Dialog
      onClose={onClose}
      className="flex h-[min(46rem,100%)] max-w-4xl flex-col overflow-hidden"
    >
      <div className="flex items-start justify-between gap-4 p-6 pb-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">Download set</h2>
          <p className="truncate text-sm text-muted-foreground">{setTitle}</p>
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
      <div className="flex items-center gap-3 px-6 pb-2 text-xs text-muted-foreground">
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={allTicked}
            disabled={!pickable.length}
            onChange={(e) =>
              setSkipped(e.target.checked ? new Set() : new Set(pickable))
            }
            className="h-4 w-4 cursor-pointer accent-[hsl(var(--primary))]"
            aria-label="Tick every track"
          />
          All
        </label>
        <span className="flex-1">
          {error
            ? null
            : searching
              ? `Finding the best file for each track: ${counts.done} of ${tracks.length}`
              : counts.missing
                ? `Found files for ${tracks.length - counts.missing} of ${tracks.length}. Nobody online has the other ${counts.missing === 1 ? "one" : counts.missing} in a good format right now.`
                : `Found a file for every track.`}
        </span>
        {searching && !error && (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
        )}
      </div>
      {error && <p className="px-6 py-4 text-sm text-red-300">{error}</p>}
      {paused && (
        <p className="mx-6 mb-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          Soulseek disconnected. Waiting for it to reconnect, then the search
          carries on.
        </p>
      )}
      <ol className="min-h-0 flex-1 space-y-0.5 overflow-auto px-4 pb-2">
        {tracks.map((t, i) => {
          const f = found[i] ?? { state: "waiting" };
          const pick = pickOf(i);
          const done = sent[i];
          const tr =
            done?.ok &&
            transferOf(transfers.items, done.file.username, done.file.filename);
          return (
            <li
              key={`${t.n}-${i}`}
              className={cn(
                "flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-accent/40",
                !ticked(i) && !done && "opacity-60",
              )}
            >
              <input
                type="checkbox"
                checked={ticked(i)}
                disabled={!pick || !!done?.ok}
                onChange={(e) => toggle(i, e.target.checked)}
                className="h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))] disabled:cursor-default"
                aria-label={`Download ${t.artist} - ${t.title}`}
              />
              <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {t.n}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  <span className="text-muted-foreground">{t.artist}</span> -{" "}
                  {t.title}
                  {t.version && (
                    <span className="text-muted-foreground">
                      {" "}
                      ({t.version})
                    </span>
                  )}
                </div>
                {pick && (
                  <div
                    className="truncate text-xs text-muted-foreground"
                    title={pick.filename}
                  >
                    {chosen[i] ? (
                      <span className={tagClass("sky", "mr-1.5")}>
                        Your choice
                      </span>
                    ) : (
                      found[i]?.instead === "original" && (
                        <span
                          className={tagClass("amber", "mr-1.5")}
                          title="Nobody online has the acapella: this is the original track"
                        >
                          Original
                        </span>
                      )
                    )}
                    {pick.name} · {pick.username}
                  </div>
                )}
              </div>
              <span className="flex w-56 shrink-0 items-center justify-end gap-2 text-xs">
                {tr ? (
                  <DownloadChip t={tr} onOpen={openDownloads} />
                ) : done && !done.ok ? (
                  <span className={tagClass("red")}>Couldn’t start</span>
                ) : pick ? (
                  <FileSummary r={pick} />
                ) : f.state === "searching" ? (
                  <span className="flex items-center gap-1.5 text-sky-300">
                    <Loader2 className="h-3 w-3 animate-spin" /> Searching…
                  </span>
                ) : f.state === "waiting" ? (
                  <span className="text-muted-foreground">Waiting</span>
                ) : f.state === "failed" ? (
                  <span className={tagClass("red")}>Couldn’t search</span>
                ) : f.state === "cancelled" ? (
                  <span className="text-muted-foreground">Not searched</span>
                ) : f.have_original ? (
                  <span
                    className={tagClass("emerald")}
                    title="Nobody online has the acapella, and you already have the original"
                  >
                    Have the original
                  </span>
                ) : (
                  <span className={tagClass("amber")}>Not found</span>
                )}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-20 shrink-0"
                disabled={
                  !!done?.ok ||
                  (!pick && ["waiting", "searching"].includes(f.state))
                }
                onClick={() => setChanging(i)}
                title={
                  pick
                    ? "See every file found for this track and choose another"
                    : "Search for this track again and choose a file"
                }
              >
                {pick ? "Change" : "Find"}
              </Button>
            </li>
          );
        })}
      </ol>
      <div className="flex items-center justify-between gap-3 border-t border-border px-6 py-3">
        <p className="min-w-0 text-xs text-muted-foreground">
          {sentCount > 0
            ? `${sentCount} ${sentCount === 1 ? "download" : "downloads"} started. They land in Staging for you to check before they go in your library.`
            : [
                "Downloads land in your Staging folder.",
                leftOut.length ? `Left out: ${leftOut.join(", ")}.` : "",
              ]
                .filter(Boolean)
                .join(" ")}
        </p>
        <div className="flex shrink-0 gap-2">
          {sentCount > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onClose();
                openDownloads();
              }}
            >
              See in Downloads
            </Button>
          )}
          <Button
            size="sm"
            disabled={!toSend.length || sending}
            onClick={() => void downloadTicked()}
          >
            {sending && <Loader2 className="h-4 w-4 animate-spin" />}
            {toSend.length
              ? `Download ${toSend.length} ${toSend.length === 1 ? "track" : "tracks"}`
              : "Download"}
          </Button>
        </div>
      </div>
      {changingTrack && changing !== null && (
        <SoulseekSearch
          want={{
            artist: changingTrack.artist,
            title: changingTrack.title,
            version: changingTrack.version,
            uri: changingTrack.uri,
            setId,
          }}
          chosen={pickOf(changing)}
          onPick={(r) => {
            setChosen((c) => ({ ...c, [changing]: r }));
            toggle(changing, true);
          }}
          onClose={() => setChanging(null)}
        />
      )}
    </Dialog>
  );
}

/** The chosen file in a few words: format, size, and how soon it can come. */
function FileSummary({ r }: { r: SoulseekResult }) {
  const lossless = ["flac", "wav", "aiff", "aif", "alac"].includes(r.format);
  return (
    <>
      <span
        className={cn(
          "uppercase",
          lossless ? "text-emerald-300" : "text-muted-foreground",
        )}
      >
        {r.format}
        {!lossless && r.bitrate ? ` ${r.bitrate}` : ""}
      </span>
      <span className="tabular-nums text-muted-foreground">{r.size_mb} MB</span>
      <span className="text-muted-foreground">
        {r.free_slot ? "Free slot" : `Queue ${r.queue}`}
      </span>
    </>
  );
}
