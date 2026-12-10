import { Check, ChevronRight, Heart, Pause, Play, X } from "lucide-react";
import { useState } from "react";
import { usePlayer } from "@/components/PlayerProvider";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { Button } from "@/components/ui/button";
import { ListSkeleton } from "@/components/ui/skeleton";
import {
  type LibraryRow,
  type WishItem,
  awaitingReview,
  openInSpotify,
  wishlistApi,
} from "@/lib/api";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { useWishlist } from "@/lib/useWishlist";
import { cn } from "@/lib/utils";

function addedOn(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const FOLDER = { staging: "Staging", library: "Library" } as const;

/** The arrived file, as the player wants it. */
function arrivalRow(i: WishItem): LibraryRow {
  const name = i.arrival!.name;
  return {
    artist: i.artist,
    title: i.title,
    version: i.version,
    format: name.split(".").pop()?.toLowerCase() ?? "",
    size_mb: null,
    folder: "",
    file: name,
    path: i.arrival!.path,
  };
}

function Cover({ src }: { src: string | null }) {
  return src ? (
    <img src={src} alt="" className="h-10 w-10 shrink-0 rounded object-cover" />
  ) : (
    <div className="h-10 w-10 shrink-0 rounded bg-muted" />
  );
}

function TrackName({ i }: { i: WishItem }) {
  return (
    <>
      <div className="truncate text-sm">
        {i.title}
        {i.version && (
          <span className="text-muted-foreground"> ({i.version})</span>
        )}
      </div>
      <div className="truncate text-xs text-muted-foreground">{i.artist}</div>
    </>
  );
}

/** A wished-for track that turned up: the Spotify track beside the file that
 *  matched it, to play and confirm (or not). */
function ArrivalCard({
  i,
  busy,
  onConfirm,
  onReject,
}: {
  i: WishItem;
  busy: boolean;
  onConfirm: () => void;
  onReject: () => void;
}) {
  const { current, isPlaying, play, toggle } = usePlayer();
  const a = i.arrival!;
  const active = current?.path === a.path;
  return (
    <li className="rounded-lg border border-sky-500/25 bg-sky-500/[0.04] p-3">
      <div className="flex items-center gap-3">
        <Cover src={i.image} />
        <div className="min-w-0 flex-1">
          <TrackName i={i} />
        </div>
        <button
          onClick={() => openInSpotify(i.uri, i.url)}
          title="Hear it on Spotify"
          className="shrink-0 rounded p-1.5 hover:bg-accent"
        >
          <SpotifyIcon />
        </button>
      </div>
      <div className="mt-2 flex items-center gap-3 rounded-md bg-background/60 p-2">
        <Button
          variant="secondary"
          size="icon"
          className="h-8 w-8 shrink-0"
          title={active && isPlaying ? "Pause" : "Play the file"}
          onClick={() => (active ? toggle() : play(arrivalRow(i)))}
        >
          {active && isPlaying ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="ml-0.5 h-4 w-4" />
          )}
        </Button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm" title={a.path}>
            {a.name}
          </div>
          <div className="text-xs text-muted-foreground">
            Found in {FOLDER[a.folder]}
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onReject}
          title="Not the right track: it won't be matched to this wish again"
        >
          Not this one
        </Button>
        <Button size="sm" disabled={busy} onClick={onConfirm}>
          <Check className="h-4 w-4" /> That’s it
        </Button>
      </div>
    </li>
  );
}

/** Tracks the user wants and doesn't have yet, and the ones that turned up. */
export function WishlistView({ onReviewed }: { onReviewed?: () => void }) {
  const w = useWishlist();
  const [busy, setBusy] = useState<string | null>(null);
  const [showGot, setShowGot] = useState(false);
  // New files may be wished-for tracks: re-check while this view is open.
  useFolderChanges("staging", () => void w.reload());
  useFolderChanges("library", () => void w.reload());

  const review = w.items?.filter(awaitingReview) ?? [];
  const wanted = w.items?.filter((i) => !i.arrival && !i.got_at) ?? [];
  const got = w.items?.filter((i) => i.got_at) ?? [];

  async function decide(i: WishItem, ok: boolean) {
    setBusy(i.uri);
    try {
      await (ok ? wishlistApi.confirm(i.uri) : wishlistApi.reject(i.uri));
      await w.reload();
      onReviewed?.();
    } finally {
      setBusy(null);
    }
  }

  const row = (i: WishItem, done = false) => (
    <li
      key={i.uri}
      className="group flex items-center gap-3 rounded-md px-2 py-2 hover:bg-accent/50"
    >
      <Cover src={i.image} />
      <div className="min-w-0 flex-1">
        <TrackName i={i} />
      </div>
      <div className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
        {done && i.arrival ? (
          <div className="max-w-[14rem] truncate">
            in your {FOLDER[i.arrival.folder]}
          </div>
        ) : (
          <>
            {i.source.playlist_name !== undefined && (
              <div className="max-w-[14rem] truncate">
                from {i.source.playlist_name || "Untitled playlist"}
              </div>
            )}
            {i.source.release_name && (
              <div className="max-w-[14rem] truncate">
                from {i.source.release_name}
              </div>
            )}
            {i.source.search && (
              <div className="max-w-[14rem] truncate">
                from search: “{i.source.search}”
              </div>
            )}
          </>
        )}
        <div>{addedOn(done && i.got_at ? i.got_at : i.added_at)}</div>
      </div>
      <button
        onClick={() => openInSpotify(i.uri, i.url)}
        title="Open in Spotify"
        className="shrink-0 rounded p-1.5 hover:bg-accent"
      >
        <SpotifyIcon />
      </button>
      <button
        onClick={() => void w.remove(i.uri)}
        title="Remove from wishlist"
        className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </li>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="px-8 pb-4 pt-8">
        <h1 className="text-2xl font-semibold tracking-tight">Wishlist</h1>
        <p className="text-sm text-muted-foreground">
          Tracks you want and don’t have yet.
          {w.items && wanted.length > 0 && ` ${wanted.length} so far.`}
        </p>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-8 pb-8">
        {w.error && <p className="mb-3 text-sm text-red-300">{w.error}</p>}
        {w.items === null && !w.error && <ListSkeleton rows={6} />}

        {review.length > 0 && (
          <section className="mb-6">
            <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
              <Heart className="h-4 w-4 fill-sky-400 text-sky-400" />
              Arrived: check {review.length === 1 ? "it’s" : "they’re"} the
              right track
            </h2>
            <p className="mb-3 text-xs text-muted-foreground">
              A file matching {review.length === 1 ? "this wish" : "these"}{" "}
              turned up. Play it to make sure it’s the right cut.
            </p>
            <ul className="space-y-2">
              {review.map((i) => (
                <ArrivalCard
                  key={i.uri}
                  i={i}
                  busy={busy === i.uri}
                  onConfirm={() => void decide(i, true)}
                  onReject={() => void decide(i, false)}
                />
              ))}
            </ul>
          </section>
        )}

        {w.items?.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <Heart className="h-8 w-8" />
            <div>Nothing here yet.</div>
            <div className="text-sm">
              In the Spotify tab, use <b>+ Wishlist</b> on tracks you don’t
              have, in a playlist or in Search.
            </div>
          </div>
        )}
        {review.length > 0 && wanted.length > 0 && (
          <h2 className="mb-1 text-sm font-semibold">Still looking</h2>
        )}
        <ul className="space-y-1">{wanted.map((i) => row(i))}</ul>

        {got.length > 0 && (
          <section className="mt-6 border-t border-border/60 pt-3">
            <button
              onClick={() => setShowGot((v) => !v)}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ChevronRight
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  showGot && "rotate-90",
                )}
              />
              Got it ({got.length})
            </button>
            {showGot && (
              <ul className="mt-2 space-y-1 opacity-80">
                {got.map((i) => row(i, true))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
