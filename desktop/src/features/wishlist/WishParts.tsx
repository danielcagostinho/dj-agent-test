// A wish's pieces: its cover, name, state tags and download progress, and
// the card for one that turned up.
import { SERVICE_NAME, ServiceIcon, serviceOf } from "@/components/ServiceIcon";
import { Check, Eye, Pause, Play } from "lucide-react";
import { usePlayer } from "@/features/player/PlayerProvider";
import { Button } from "@/components/ui/button";
import { openInSpotify } from "@/features/spotify/api";
import { type WishItem } from "@/features/wishlist/api";
import { type LibraryRow } from "@/lib/api";
import { cn } from "@/lib/utils";

export const FOLDER = { staging: "Staging", library: "Library" } as const;

/** The arrived file, as the player wants it. */
export function arrivalRow(i: WishItem): LibraryRow {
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

export function Cover({ src }: { src: string | null }) {
  return src ? (
    <img src={src} alt="" className="h-10 w-10 shrink-0 rounded object-cover" />
  ) : (
    <div className="h-10 w-10 shrink-0 rounded bg-muted" />
  );
}

export function TrackName({ i }: { i: WishItem }) {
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
export function ArrivalCard({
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
        {/* Wishes added as written have no Spotify or Deezer page to open. */}
        {i.url && i.kind !== "manual" && (
          <button
            onClick={() => openInSpotify(i.uri, i.url)}
            title={`Hear it on ${SERVICE_NAME[serviceOf(i.uri)]}`}
            className="shrink-0 rounded p-1.5 hover:bg-accent"
          >
            <ServiceIcon uri={i.uri} />
          </button>
        )}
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


/** A wish's state beside its name: how a Soulseek download is going, found
 *  there, watched, a remix only found as the original. */
export function WishTags({ i, soulseek }: { i: WishItem; soulseek: boolean }) {
  const f = soulseek ? i.soulseek : undefined;
  const dl = f?.download;
  const tag = "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium";
  return (
    <>
      {dl && <DownloadTag dl={dl} />}
      {f?.found_at && !dl && (
        <span
          title={
            f.count
              ? `${f.count} matching file${f.count === 1 ? "" : "s"} at the last check`
              : "Found before; nobody sharing it was online at the last check"
          }
          className={cn(tag, "bg-sky-500/15 text-sky-300")}
        >
          On Soulseek{f.best ? ` · ${f.best}` : ""}
        </span>
      )}
      {f?.watched && !f.found_at && !dl && (
        <span
          title="Watching on Soulseek: checked once a day"
          className={cn(tag, "flex items-center gap-1 bg-sky-500/10 text-sky-300")}
        >
          <Eye className="h-3 w-3" /> Watching
        </span>
      )}
      {i.kind === "remix" && (
        <span
          title="Only the original was found: this remix is what's wished for"
          className={cn(tag, "bg-muted font-normal text-muted-foreground")}
        >
          Remix · original found
        </span>
      )}
    </>
  );
}


/** How a download started from Find on Soulseek is going. */
export function DownloadTag({
  dl,
}: {
  dl: NonNullable<NonNullable<WishItem["soulseek"]>["download"]>;
}) {
  const [label, tone, tip] =
    dl.state === "done"
      ? [
          "Downloaded",
          "bg-emerald-500/15 text-emerald-300",
          `${dl.name}: in your downloads folder`,
        ]
      : dl.state === "failed" && /share/i.test(dl.reason ?? "")
        ? [
            "Turned down: not sharing",
            "bg-red-500/15 text-red-300",
            `${dl.name}: this person only sends to users who share. Share a folder in Settings → Experimental → Soulseek, then try again.`,
          ]
        : dl.state === "failed"
          ? [
              "Download failed",
              "bg-red-500/15 text-red-300",
              `${dl.name}: ${dl.reason ?? "failed"}`,
            ]
          : dl.state === "downloading"
            ? [
                `Downloading ${dl.percent ?? 0}%`,
                "bg-sky-500/15 text-sky-300",
                dl.name,
              ]
            : dl.state === "queued"
              ? [
                  "Queued",
                  "bg-sky-500/15 text-sky-300",
                  `${dl.name}: waiting for the peer`,
                ]
              : ["Download started", "bg-muted text-muted-foreground", dl.name];
  return (
    <span
      title={tip}
      className={cn(
        "relative shrink-0 overflow-hidden rounded px-1.5 py-0.5 text-[10px] font-medium",
        tone,
      )}
    >
      {dl.state === "downloading" && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 bg-sky-500/25 transition-[width] duration-700"
          style={{ width: `${dl.percent ?? 0}%` }}
        />
      )}
      <span className="relative">{label}</span>
    </span>
  );
}
