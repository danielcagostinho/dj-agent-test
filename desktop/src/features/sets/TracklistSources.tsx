// Where a set's tracklist comes from: one choice per source, each showing how
// many tracks it has (or that there's none, or that it hasn't been looked for).
import { ExternalLink, Loader2, PenLine, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import type {
  SavedSet,
  SharedSource,
  TracklistSource,
} from "@/features/sets/api";
import { cn } from "@/lib/utils";

const PAGE_SOURCES: TracklistSource[] = ["chapters", "description", "comment"];
const SHARED: SharedSource[] = [
  "shared",
  "shared-2",
  "shared-3",
  "shared-4",
  "shared-5",
];

export const SOURCE_LABEL: Record<TracklistSource, string> = {
  "1001": "1001Tracklists",
  chapters: "Chapters",
  description: "Description",
  comment: "Comment",
  custom: "Your own",
  shared: "Shared",
  "shared-2": "Shared 2",
  "shared-3": "Shared 3",
  "shared-4": "Shared 4",
  "shared-5": "Shared 5",
};

/** A source's name for this set (an Apple Music album's "chapters" are its
 *  own track list). */
export function sourceLabel(
  set: Pick<SavedSet, "platform">,
  source: TracklistSource,
): string {
  return set.platform === "apple" && source === "chapters"
    ? "Apple Music"
    : SOURCE_LABEL[source];
}

/** Tracks in a stored tracklist's text (one per line). */
function count(text: string | undefined) {
  return text ? text.split("\n").filter((l) => l.trim()).length : 0;
}

export function TracklistSources({
  set,
  looking,
  onPick,
  onFind1001,
  onWriteOwn,
  onLookAgain,
  writing = false,
}: {
  set: SavedSet;
  /** The user is writing (or editing) a tracklist: that's "Your own". */
  writing?: boolean;
  /** The page is being looked at for its tracklists. */
  looking: boolean;
  onPick: (source: TracklistSource) => void;
  onFind1001: () => void;
  onWriteOwn: () => void;
  onLookAgain: () => void;
}) {
  const yt = set.platform === "youtube";
  // An Apple Music album's tracklist is its own track list, timed: kept as
  // its "chapters".
  const apple = set.platform === "apple";
  const site = yt ? "YouTube" : apple ? "Apple Music" : "SoundCloud";
  const found = set.tracklist_sources ?? {};
  const current = writing ? "custom" : (set.tracklist_source ?? null);

  const where: Record<TracklistSource, string> = {
    "1001": "1001Tracklists",
    chapters: apple ? "the album's tracks" : "the video's chapters",
    description: `the ${site} description`,
    comment: "the top comment",
    custom: "your own",
    shared: "another tester (the newest)",
    "shared-2": "another tester",
    "shared-3": "another tester",
    "shared-4": "another tester",
    "shared-5": "another tester",
  };

  // Saved from 1001Tracklists: no page of its own, only its import and yours.
  const only1001 = set.platform === "1001";
  const options: TracklistSource[] = [
    "1001",
    ...(!only1001 && (yt || apple) ? (["chapters"] as const) : []),
    ...(apple || only1001 ? [] : (["description"] as const)),
    // A comment is only worth offering when one had a tracklist.
    ...(found.comment ? (["comment"] as const) : []),
    "custom",
    // Other testers' versions, only those there are.
    ...SHARED.filter((k) => found[k]),
  ];

  function option(source: TracklistSource) {
    const n = count(found[source]);
    const page = PAGE_SOURCES.includes(source);
    let detail: ReactNode = n || null;
    let title = `Show the tracklist from ${where[source]} (${n} tracks)`;
    let onClick = () => onPick(source);
    let disabled = false;
    if (!n && source === "1001") {
      detail = <ExternalLink className="h-3 w-3" />;
      title = "Find this set on 1001Tracklists and import its tracklist";
      onClick = onFind1001;
    } else if (!n && source === "custom") {
      detail = <PenLine className="h-3 w-3" />;
      title = "Type or paste the tracklist yourself";
      onClick = onWriteOwn;
    } else if (!n && page && (looking || !set.sources_checked)) {
      detail = looking ? <Loader2 className="h-3 w-3 animate-spin" /> : "?";
      title = `Look for a tracklist in ${where[source]}`;
      onClick = onLookAgain;
      disabled = looking;
    } else if (!n) {
      detail = "None";
      title = `No tracklist in ${where[source]}`;
      disabled = true;
    }
    const on = current === source;
    return (
      <button
        key={source}
        role="radio"
        aria-checked={on}
        disabled={disabled}
        title={title}
        onClick={on ? undefined : onClick}
        className={cn(
          "flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-xs transition-colors",
          on
            ? "bg-accent font-medium text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground",
          disabled && "pointer-events-none opacity-50",
        )}
      >
        {sourceLabel(set, source)}
        {detail !== null && (
          <span
            className={cn(
              "tabular-nums",
              on ? "text-muted-foreground" : "text-muted-foreground/70",
            )}
          >
            {detail}
          </span>
        )}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <div
        role="radiogroup"
        aria-label="Where the tracklist comes from"
        className="flex flex-wrap items-center gap-0.5 rounded-md border border-border/60 p-0.5"
      >
        {options.map(option)}
      </div>
      {!only1001 && (
        <button
          onClick={onLookAgain}
          disabled={looking}
          title={
            apple
              ? "Look on Apple Music again for the album's tracks"
              : `Look on ${site} again for its chapters and description`
          }
          aria-label={`Look on ${site} again`}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", looking && "animate-spin")} />
        </button>
      )}
    </div>
  );
}
