import {
  ChevronDown,
  Disc3,
  ListMusic,
  Pause,
  Play,
  Search,
  X,
} from "lucide-react";
import { Menu } from "@/components/ui/menu";
import { type ReactNode, useEffect, useState } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { QualityBadge } from "@/features/library/Quality";
import { clock } from "@/lib/clock";
import {
  type Neighbour,
  type QualityReport,
  type TrackSet,
  trackApi,
} from "@/features/library/api";
import { type LibraryRow, api } from "@/lib/api";
import { openSet } from "@/features/sets/openSet";
import { Dialog } from "@/components/ui/dialog";
import { tagClass } from "@/components/ui/tag";

/** A library track's details: what it is, its quality, and the saved sets
 *  it was played in. */
export function TrackDetails({
  row,
  extra,
  quality,
  playing,
  onPlay,
  onCheckQuality,
  onFindRemixes,
  onFindExtended,
  metadata,
  onClose,
}: {
  row: LibraryRow;
  /** Album / year / genre / label, from the file or its catalogue match. */
  extra: { album?: string; year?: string; genre?: string; label?: string };
  quality?: QualityReport;
  playing: boolean;
  onPlay: () => void;
  onCheckQuality: () => void;
  onFindRemixes: () => void;
  /** Search Soulseek for the extended cut (when this isn't it). */
  onFindExtended?: () => void;
  /** The catalogue match's status pill (opens the match). */
  metadata?: ReactNode;
  onClose: () => void;
}) {
  const [sets, setSets] = useState<TrackSet[] | null>(null);
  const [artFailed, setArtFailed] = useState(false); // no embedded cover
  useEffect(() => {
    trackApi
      .sets(row.artist, row.title, row.version)
      .then(setSets)
      .catch(() => setSets([]));
  }, [row.artist, row.title, row.version]);

  const facts: [string, string | undefined | null][] = [
    ["Album", extra.album],
    ["Year", extra.year],
    ["Genre", extra.genre],
    ["Label", extra.label],
    ["Format", row.format.toUpperCase()],
    ["Size", row.size_mb ? `${row.size_mb} MB` : null],
    ["Folder", row.folder || "(top level)"],
  ];

  return (
    <Dialog onClose={onClose} className="flex max-w-2xl flex-col p-6">
      <div className="mb-5 flex items-start gap-4">
        {artFailed ? (
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground">
            <Disc3 className="h-8 w-8" />
          </div>
        ) : (
          <img
            src={api.libraryArtUrl(row.path)}
            alt=""
            onError={() => setArtFailed(true)}
            className="h-20 w-20 shrink-0 rounded-md object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold leading-snug">
            {row.title}
            {row.version && (
              <span className="font-normal text-muted-foreground">
                {" "}
                ({row.version})
              </span>
            )}
          </h2>
          <p className="text-sm text-muted-foreground">{row.artist}</p>
          <div className="mt-2 flex items-center gap-2">
            <button
              onClick={onPlay}
              className="flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground"
            >
              {playing ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {playing ? "Pause" : "Play"}
            </button>
            {quality ? (
              <QualityBadge report={quality} onClick={onCheckQuality} />
            ) : (
              <button
                onClick={onCheckQuality}
                className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Check quality
              </button>
            )}
            <Menu
              label="Find other versions"
              trigger={
                <>
                  <Search className="h-3.5 w-3.5" />
                  <span className="text-[11px]">Find</span>
                  <ChevronDown className="h-3 w-3" />
                </>
              }
              triggerClassName="h-6 gap-1"
              items={[
                {
                  label: "Find remixes",
                  title:
                    "Other versions of this track (remixes, edits, dubs), from Deezer",
                  onSelect: onFindRemixes,
                },
                onFindExtended && {
                  label: "Find Extended Mix",
                  title: "Search Soulseek for the extended cut",
                  onSelect: onFindExtended,
                },
              ]}
            />
            {metadata}
          </div>
        </div>
        <button
          onClick={onClose}
          title="Close"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-1.5 text-sm">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd
                className="truncate"
                title={k === "Folder" ? row.path : undefined}
              >
                {v}
              </dd>
            </div>
          ))}
      </dl>

      <section className="mt-6 min-h-0 overflow-auto">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <ListMusic className="h-4 w-4" /> Seen in sets
        </h3>
        {sets === null && (
          <p className="text-xs text-muted-foreground">Looking…</p>
        )}
        {sets?.length === 0 && (
          <p className="text-xs text-muted-foreground">
            Not in any of your saved sets’ tracklists yet.
          </p>
        )}
        <ul className="space-y-2">
          {sets?.map((s) => (
            <li key={`${s.id}-${s.n}`} className="rounded-md">
              <button
                onClick={() => {
                  onClose();
                  openSet(s.id, s.at);
                }}
                title={
                  s.at !== null
                    ? "Open the set and play from here"
                    : "Open the set"
                }
                className="flex w-full items-center gap-3 rounded-md p-1.5 text-left hover:bg-accent/50"
              >
                {s.image ? (
                  <img
                    src={s.image}
                    alt=""
                    className="h-8 w-14 shrink-0 rounded object-cover"
                  />
                ) : (
                  <span className="h-8 w-14 shrink-0 rounded bg-muted" />
                )}
                <span className="min-w-0 flex-1 truncate text-sm">
                  {s.title}
                </span>
                <PlatformIcon platform={s.platform} className="h-3.5 w-3.5" />
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  Track {s.n}
                  {s.at !== null && ` · ${clock(s.at)}`}
                </span>
              </button>
              {(s.before || s.after || s.with.length > 0) && (
                <div className="ml-[4.25rem] mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                  {s.before && <Around label="Before" t={s.before} />}
                  {s.with.map((w) => (
                    <Around key={`${w.artist}-${w.title}`} label="With" t={w} />
                  ))}
                  {s.after && <Around label="After" t={s.after} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </Dialog>
  );
}

/** One track played next to it: "Before  Artist – Title (Version) ✓". */
function Around({ label, t }: { label: string; t: Neighbour }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-12 shrink-0 text-muted-foreground/70">{label}</span>
      <span className="min-w-0 truncate">
        {t.id ? (
          "ID"
        ) : (
          <>
            {t.artist} – <span className="text-foreground/90">{t.title}</span>
            {t.version && ` (${t.version})`}
          </>
        )}
      </span>
      {t.owned && (
        <span title="In your library" className={tagClass("emerald")}>
          In library
        </span>
      )}
    </div>
  );
}
