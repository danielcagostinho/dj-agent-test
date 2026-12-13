import { useSetPlayer } from "@/features/sets/SetPlayer";
import { clock } from "@/lib/clock";
import { openSet } from "@/features/sets/openSet";
import { SERVICE_NAME, ServiceIcon, serviceOf } from "@/components/ServiceIcon";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { WishlistLookup } from "@/features/wishlist/WishlistLookup";
import { useFeatures } from "@/lib/useFeatures";
import {
  Check,
  Download,
  Eye,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Heart,
  HelpCircle,
  ListPlus,
  Pause,
  Radio,
  Play,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { usePlayer } from "@/features/player/PlayerProvider";
import { TracklistImport } from "@/features/wishlist/TracklistImport";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { ListSkeleton } from "@/components/ui/skeleton";
import { setsApi } from "@/features/sets/api";
import { soulseekApi } from "@/features/soulseek/api";
import { openInSpotify } from "@/features/spotify/api";
import { isTracklistsUrl, open1001 } from "@/features/tracklists/api";
import { type WishItem, awaitingReview, wishlistApi } from "@/features/wishlist/api";
import { type LibraryRow } from "@/lib/api";
import { useEscape } from "@/lib/useEscape";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { useWishlist } from "@/features/wishlist/useWishlist";
import { cn } from "@/lib/utils";

function addedOn(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const FOLDER = { staging: "Staging", library: "Library" } as const;

/** A tracklist page: 1001Tracklists ones in the app (signed in), others in
 *  the browser. */
function checkTracklist(url: string) {
  if (isTracklistsUrl(url)) open1001({ url });
  else window.open(url, "_blank");
}
const PAGE_SIZE = 20;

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

/** Tracks the user wants and doesn't have yet, and the ones that turned up. */
export function WishlistView({
  onReviewed,
  pendingImport,
  onImportOpened,
}: {
  onReviewed?: () => void;
  /** A tracklist imported from the 1001Tracklists panel, to open the paste
   *  panel with (read and looked up straight away). */
  pendingImport?: { text: string; url: string } | null;
  onImportOpened?: () => void;
}) {
  const w = useWishlist();
  const reloadWishes = w.reload; // stable (useCallback in useWishlist)
  const [busy, setBusy] = useState<string | null>(null);
  const [showGot, setShowGot] = useState(false);
  const [page, setPage] = useState(0);
  const [importing, setImporting] = useState(false);
  const [initial, setInitial] = useState<{ text: string; url: string } | null>(
    null,
  );
  const [importKey, setImportKey] = useState(0);
  const [tlQuery, setTlQuery] = useState("");
  useEffect(() => {
    if (!pendingImport) return;
    setInitial(pendingImport);
    setImportKey((k) => k + 1); // a fresh panel, even if one was open
    setImporting(true);
    onImportOpened?.();
  }, [pendingImport, onImportOpened]);
  const [added, setAdded] = useState<number | null>(null);
  // New files may be wished-for tracks: re-check while this view is open.
  // Downloads in progress: keep their rows up to date.
  const downloading = w.items?.some((i) =>
    ["queued", "downloading"].includes(i.soulseek?.download?.state ?? ""),
  );
  useEffect(() => {
    if (!downloading) return;
    const t = window.setInterval(() => void w.reload(), 4000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloading]);
  useFolderChanges("staging", () => void w.reload());
  useFolderChanges("library", () => void w.reload());

  // Filter: every typed word must appear in the artist, title, version or
  // where it came from (like the Library's search).
  const [filter, setFilter] = useState("");
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // And by saved set: the tracks a set plays that are on the wishlist.
  const [inSet, setInSet] = useState("");
  const setOptions = (() => {
    const by = new Map<string, { id: string; title: string; n: number }>();
    for (const i of w.items ?? []) {
      if (i.got_at) continue;
      for (const s of i.in_sets ?? []) {
        const o = by.get(s.id) ?? { ...s, n: 0 };
        o.n += 1;
        by.set(s.id, o);
      }
    }
    return [...by.values()].sort((a, b) => a.title.localeCompare(b.title));
  })();
  // A set that's gone (deleted, or nothing left wished from it): all sets.
  const activeSet = setOptions.some((o) => o.id === inSet) ? inSet : "";
  const items = w.items?.filter(
    (i) =>
      (!activeSet || !!i.in_sets?.some((s) => s.id === activeSet)) &&
      (!words.length ||
      words.every((wd) =>
        [
          i.artist,
          i.title,
          i.version,
          i.source.playlist_name,
          i.source.tracklist,
          i.source.release_name,
        ]
          .join(" ")
          .toLowerCase()
          .includes(wd),
      )),
  );
  const review = items?.filter(awaitingReview) ?? [];
  const wanted =
    items?.filter((i) => !i.arrival && !i.got_at && i.kind !== "id") ?? [];
  // Long wishlists page, so the IDs and Got it sections stay in reach.
  // Still looking, grouped by the saved set each came from (or plays it),
  // newest first; a wish in several sets shows once, under where it came from.
  const [bySet, setBySet] = useState(
    () => localStorage.getItem("wishlist.bySet") === "1",
  );
  useEffect(
    () => localStorage.setItem("wishlist.bySet", bySet ? "1" : "0"),
    [bySet],
  );
  const setGroups = (() => {
    const groups = new Map<
      string,
      { key: string; id: string | null; title: string; items: WishItem[] }
    >();
    for (const i of wanted) {
      const s = i.from_set ?? i.in_sets?.[0] ?? null;
      const key = s?.id ?? "other";
      const g = groups.get(key) ?? {
        key,
        id: s?.id ?? null,
        title: s?.title ?? "Not from a saved set",
        items: [],
      };
      g.items.push(i);
      groups.set(key, g);
    }
    const newest = (g: { items: WishItem[] }) =>
      Math.max(...g.items.map((i) => i.added_at));
    return [...groups.values()].sort(
      (a, b) =>
        Number(a.key === "other") - Number(b.key === "other") ||
        newest(b) - newest(a),
    );
  })();
  // Which groups are open (the first, to begin with).
  const [openGroups, setOpenGroups] = useState<Set<string> | null>(null);
  const isOpen = (key: string) =>
    openGroups ? openGroups.has(key) : key === setGroups[0]?.key;
  const toggleGroup = (key: string) =>
    setOpenGroups((cur) => {
      const next = new Set(
        cur ?? (setGroups[0] ? [setGroups[0].key] : []),
      );
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const pages = bySet ? 1 : Math.max(1, Math.ceil(wanted.length / PAGE_SIZE));
  const shown = Math.min(page, pages - 1); // e.g. after removing the last on a page
  // Unidentified tracks, grouped by the tracklist they came from.
  const idGroups = new Map<string, WishItem[]>();
  for (const i of items ?? []) {
    if (i.kind !== "id") continue;
    const key = i.source.tracklist_url ?? "";
    idGroups.set(key, [...(idGroups.get(key) ?? []), i]);
  }
  for (const g of idGroups.values())
    g.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const got = items?.filter((i) => i.got_at) ?? [];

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

  const { features } = useFeatures();
  // A wish's moment in its set, played here in the set player bar (its stretch
  // highlighted on the timeline), without leaving the wishlist.
  const setPlayer = useSetPlayer();
  async function hearInSet(id: string, at: number) {
    const set = (await setsApi.all()).find((x) => x.id === id);
    if (set) setPlayer.playAt(set, at);
  }
  const [slsk, setSlsk] = useState<{
    artist: string;
    title: string;
    version: string;
    uri: string;
  } | null>(null);
  // Wishes watched on Soulseek (the Watching report).
  const watching = (w.items ?? []).filter(
    (i) => i.soulseek?.watched && !i.got_at,
  );
  const [showWatching, setShowWatching] = useState(false);
  const row = (i: WishItem, done = false) => (
    <li
      key={i.uri}
      className="group flex items-center gap-3 rounded-md px-2 py-2 hover:bg-accent/50"
    >
      <Cover src={i.image} />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="min-w-0">
          <TrackName i={i} />
        </div>
        {!done && <WishTags i={i} soulseek={features.soulseek} />}
      </div>
      <div className="hidden w-64 shrink-0 text-right text-xs text-muted-foreground sm:block">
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
            {i.source.tracklist &&
              (i.from_set ? (
                <div className="flex max-w-[16rem] items-center justify-end gap-1">
                  <button
                    onClick={() => openSet(i.from_set!.id)}
                    title={`Open the set “${i.from_set.title}”`}
                    className="truncate hover:text-foreground hover:underline"
                  >
                    from “{i.from_set.title}”
                  </button>
                  {i.from_set.at !== null && (
                    <button
                      onClick={() =>
                        void hearInSet(i.from_set!.id, i.from_set!.at!)
                      }
                      title={`Hear it in the set, here (from ${clock(i.from_set.at)})`}
                      aria-label="Hear it in the set"
                      className="flex shrink-0 items-center gap-0.5 rounded px-1 text-sky-300 hover:bg-accent hover:text-sky-200"
                    >
                      <Play className="h-3 w-3" />
                      <span className="tabular-nums">
                        {clock(i.from_set.at)}
                      </span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="max-w-[14rem] truncate">
                  from tracklist “{i.source.tracklist}”
                </div>
              ))}
            {i.source.search && (
              <div className="max-w-[14rem] truncate">
                from search: “{i.source.search}”
              </div>
            )}
          </>
        )}
        <div>{addedOn(done && i.got_at ? i.got_at : i.added_at)}</div>
      </div>
      {/* The same actions on every row, in the same places. */}
      <div className="flex shrink-0 items-center gap-0.5">
        {!done && features.soulseek && i.kind !== "id" ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-8 shrink-0 p-0"
            title="Search and download on Soulseek"
            aria-label="Search on Soulseek"
            onClick={() =>
              setSlsk({
                artist: i.artist,
                title: i.title,
                version: i.version ?? "",
                uri: i.uri,
              })
            }
          >
            <Download className="h-4 w-4" />
          </Button>
        ) : (
          features.soulseek && <span className="w-8" />
        )}
        <Menu
          label="More"
          items={[
            i.kind !== "manual" && {
              label:
                i.kind === "remix"
                  ? `Hear the original on ${SERVICE_NAME[serviceOf(i.original_uri ?? i.uri)]}`
                  : `Open in ${SERVICE_NAME[serviceOf(i.uri)]}`,
              icon: <ServiceIcon uri={i.original_uri ?? i.uri} />,
              onSelect: () => openInSpotify(i.original_uri ?? i.uri, i.url),
            },
            !done &&
              features.soulseek &&
              i.kind !== "id" && {
                label: i.soulseek?.watched
                  ? "Stop watching on Soulseek"
                  : "Watch on Soulseek: check once a day",
                icon: <Eye />,
                title: i.soulseek?.watched
                  ? "Stop checking Soulseek for this track"
                  : "Check Soulseek for this track once a day and tell me when it's there",
                onSelect: () =>
                  void soulseekApi
                    .watch(i.uri, !i.soulseek?.watched)
                    .catch(() => {})
                    .then(() => w.reload()),
              },
          ]}
        />
        <button
          onClick={() => void w.remove(i.uri)}
          title="Remove from wishlist"
          className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </li>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start justify-between gap-4 px-8 pb-4 pt-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Wishlist</h1>
          <p className="text-sm text-muted-foreground">
            Tracks you want and don’t have yet.
            {w.items && wanted.length > 0 && ` ${wanted.length} so far.`}
            {added !== null && (
              <span className="ml-2 text-sky-300">
                Added {added} from the tracklist.
              </span>
            )}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {features.soulseek && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowWatching(true)}
              title="What you're watching on Soulseek, and how it's going"
            >
              <Eye className="h-4 w-4" /> Watching
              {watching.length > 0 && ` (${watching.length})`}
            </Button>
          )}
          <WishlistLookup onDone={reloadWishes} />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (tlQuery.trim().length >= 2)
                open1001({ query: tlQuery, target: { kind: "wishlist" } });
            }}
            title="Search 1001Tracklists for a set, then import its tracklist here"
          >
            <SearchInput
              value={tlQuery}
              onChange={setTlQuery}
              placeholder="Search 1001Tracklists…"
              className="w-64"
              size="sm"
            />
          </form>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setInitial(null);
              setImporting(true);
            }}
          >
            <ListPlus className="h-4 w-4" /> Paste tracklist
          </Button>
        </div>
      </header>
      {importing && (
        <TracklistImport
          key={importKey}
          initial={initial ?? undefined}
          onClose={() => {
            setImporting(false);
            setInitial(null);
          }}
          onAdded={(n) => {
            setAdded(n);
            void w.reload();
          }}
        />
      )}
      {!!w.items?.length && (
        <div className="flex items-center gap-3 px-8 pb-3">
          <SearchInput
            value={filter}
            onChange={(v) => {
              setFilter(v);
              setPage(0);
            }}
            placeholder="Filter your wishlist…"
            className="w-72"
          />
          {setOptions.length > 0 && (
            <Select
              size="sm"
              value={activeSet}
              onChange={(e) => {
                setInSet(e.target.value);
                setPage(0);
              }}
              title="Only the tracks a saved set plays"
              className="max-w-xs"
            >
              <option value="">All sets</option>
              {setOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title} ({o.n})
                </option>
              ))}
            </Select>
          )}
          {(words.length > 0 || !!activeSet) && (
            <span className="text-xs text-muted-foreground">
              {(items?.length ?? 0).toLocaleString()} of{" "}
              {w.items.length.toLocaleString()}
            </span>
          )}
        </div>
      )}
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
              have, in a playlist or in Search. Or paste a set’s tracklist.
            </div>
          </div>
        )}
        {(review.length > 0 || idGroups.size > 0 || pages > 1 || bySet) &&
          wanted.length > 0 && (
            <div className="mb-1 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold">Still looking</h2>
                <button
                  onClick={() => setBySet((b) => !b)}
                  aria-pressed={bySet}
                  title="Group the tracks by the set they came from"
                  className={cn(
                    "flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs",
                    bySet
                      ? "border-primary/60 bg-primary/15 text-foreground"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Radio className="h-3.5 w-3.5" /> By set
                </button>
              </div>
              {pages > 1 && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <button
                    onClick={() => setPage(shown - 1)}
                    disabled={shown === 0}
                    title="Previous page"
                    aria-label="Previous page"
                    className="rounded p-1 hover:bg-accent hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="tabular-nums">
                    {shown * PAGE_SIZE + 1}–
                    {Math.min((shown + 1) * PAGE_SIZE, wanted.length)} of{" "}
                    {wanted.length}
                  </span>
                  <button
                    onClick={() => setPage(shown + 1)}
                    disabled={shown >= pages - 1}
                    title="Next page"
                    aria-label="Next page"
                    className="rounded p-1 hover:bg-accent hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        {bySet ? (
          <div className="space-y-1">
            {setGroups.map((g) => (
              <section key={g.key}>
                <div className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40">
                  <button
                    onClick={() => toggleGroup(g.key)}
                    aria-expanded={isOpen(g.key)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
                  >
                    <ChevronRight
                      className={cn(
                        "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                        isOpen(g.key) && "rotate-90",
                      )}
                    />
                    <span className="truncate font-medium">{g.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {g.items.length}
                    </span>
                  </button>
                  {g.id && (
                    <button
                      onClick={() => openSet(g.id!)}
                      className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
                    >
                      Open set
                    </button>
                  )}
                </div>
                {isOpen(g.key) && (
                  <ul className="mb-2 ml-4 space-y-1">
                    {g.items.map((i) => row(i))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        ) : (
          <ul className="space-y-1">
            {wanted
              .slice(shown * PAGE_SIZE, (shown + 1) * PAGE_SIZE)
              .map((i) => row(i))}
          </ul>
        )}

        {idGroups.size > 0 && (
          <section className="mt-6">
            <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
              <HelpCircle className="h-4 w-4 text-sky-400" />
              IDs to check back on
            </h2>
            <p className="mb-3 text-xs text-muted-foreground">
              Unidentified tracks from sets you pasted. Check the tracklist to
              see if they’ve been named yet.
            </p>
            <div className="space-y-3">
              {[...idGroups.entries()].map(([url, ids]) => (
                <div
                  key={url}
                  className="rounded-lg border border-border/60 bg-card/40 p-3"
                >
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <div className="min-w-0 truncate text-sm font-medium">
                      {ids[0].source.tracklist || "Pasted tracklist"}
                    </div>
                    {url && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => checkTracklist(url)}
                        title={`See if these have been identified: ${url}`}
                        className="shrink-0 text-sky-300 hover:text-sky-200"
                      >
                        Check the tracklist{" "}
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  <ul className="space-y-0.5">
                    {ids.map((i) => (
                      <li
                        key={i.uri}
                        className="group flex items-center gap-3 rounded-md px-2 py-1 hover:bg-accent/50"
                      >
                        <span className="w-14 shrink-0 text-xs tabular-nums text-muted-foreground">
                          Track {i.position}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-sm">
                          {i.artist || "ID"} - {i.title || "ID"}
                          {i.version && (
                            <span className="text-muted-foreground">
                              {" "}
                              ({i.version})
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {addedOn(i.added_at)}
                        </span>
                        {i.source.tracklist_url && (
                          <button
                            onClick={() =>
                              checkTracklist(i.source.tracklist_url!)
                            }
                            title="Check the tracklist: has this been identified?"
                            className="shrink-0 rounded px-2 py-1 text-xs text-sky-300 opacity-0 hover:bg-accent hover:text-sky-200 focus-visible:opacity-100 group-hover:opacity-100"
                          >
                            Check
                          </button>
                        )}
                        <button
                          onClick={() => void w.remove(i.uri)}
                          title="Stop tracking this ID"
                          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        )}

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
      {showWatching && (
        <WatchingReport
          items={watching}
          onSearch={(i) =>
            setSlsk({
              artist: i.artist,
              title: i.title,
              version: i.version ?? "",
              uri: i.uri,
            })
          }
          onStop={(i) =>
            void soulseekApi
              .watch(i.uri, false)
              .catch(() => {})
              .then(() => w.reload())
          }
          onClose={() => setShowWatching(false)}
        />
      )}
      {slsk && (
        <SoulseekSearch
          want={slsk}
          watched={
            !!w.items?.find((i) => i.uri === slsk.uri)?.soulseek?.watched
          }
          onWatchChange={() => void w.reload()}
          onClose={() => setSlsk(null)}
        />
      )}
    </div>
  );
}

/** A wish's state beside its name: how a Soulseek download is going, found
 *  there, watched, a remix only found as the original. */
function WishTags({ i, soulseek }: { i: WishItem; soulseek: boolean }) {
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
function WatchingReport({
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
                {f.download ? (
                  <DownloadTag dl={f.download} />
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

/** How a download started from Find on Soulseek is going. */
function DownloadTag({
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
        "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
        tone,
      )}
    >
      {label}
    </span>
  );
}
