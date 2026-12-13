import { setSearchQuery } from "@/features/sets/setQuery";
import { useFeatures } from "@/lib/useFeatures";
import {
  ClipboardPaste,
  Crosshair,
  ExternalLink,
  ListMusic,
  ListPlus,
  Loader2,
  Play,
  Plus,
  Radio,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
  RefreshCw,
  Download,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { clock } from "@/lib/clock";
import {
  SETS_CHANGED,
  SetPlayerSlot,
  useSetPlayer,
} from "@/features/sets/SetPlayer";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { TracklistImport } from "@/features/wishlist/TracklistImport";
import { ForYouView } from "@/features/sets/ForYou";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { ListSkeleton } from "@/components/ui/skeleton";
import {
  ALL,
  CrateBar,
  CratePicker,
  type CrateView,
  FAVOURITES,
  ListOptions,
} from "@/features/sets/SetCrates";
import {
  type GroupBy,
  type SortBy,
  groupSets,
  inProgress,
  sortSets,
} from "@/features/sets/setGroups";
import { type Crate, type SavedSet, type TrackStatus, type YouTubeResult, setsApi } from "@/features/sets/api";
import { isTracklistsUrl, open1001, readClipboard } from "@/features/tracklists/api";
import { OPEN_SET, takePendingSet } from "@/features/sets/openSet";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { useSpotify } from "@/features/spotify/useSpotify";
import { cn } from "@/lib/utils";

const PLATFORM = { youtube: "YouTube", soundcloud: "SoundCloud" } as const;
const FOR_YOU = "for-you"; // the For you page, in place of a set
const PREVIEW = "preview"; // a suggestion opened without saving it

/** Paste (or edit) a set's tracklist and its page link. */
function TracklistEditor({
  set,
  onSaved,
  onCancel,
}: {
  set: SavedSet;
  onSaved: (s: SavedSet) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(set.tracklist_text ?? "");
  const [url, setUrl] = useState(set.tracklist_url ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const link = url.trim() || /https?:\/\/\S+/.exec(text)?.[0] || null;
      onSaved(await setsApi.setTracklist(set.id, text, link));
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={
          "Paste the set's tracklist: from 1001Tracklists (Find on 1001Tracklists → Tracklist Actions → export tracklist → Copy & Close, then Paste from clipboard), the video description, or your own notes.\n\n0:00 Artist - Title\n4:12 Artist - Title (Remix)\n8:30 ID - ID"
        }
        className="min-h-[12rem] w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <Input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="Link to the tracklist page (optional; found in a 1001Tracklists paste)"
      />
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="mr-auto"
          onClick={async () => {
            const clip = await readClipboard();
            if (clip?.trim()) setText(clip);
          }}
        >
          <ClipboardPaste className="h-4 w-4" /> Paste from clipboard
        </Button>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button size="sm" onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
          tracklist
        </Button>
      </div>
    </div>
  );
}

function SetDetail({
  set,
  onChanged,
  onRemoved,
  onSave,
  crates,
  onCreateCrate,
}: {
  set: SavedSet;
  onChanged: (s: SavedSet) => void;
  onRemoved: () => void;
  /** The user's crates, to file this set into (saved sets only). */
  crates?: Crate[];
  onCreateCrate?: (name: string) => Promise<Crate | null>;
  /** Given for a set shown without saving it (a For you suggestion): its
   *  page offers Save, and leaves out what needs a saved set. */
  onSave?: () => void;
}) {
  const preview = !!onSave;
  const player = useSetPlayer();
  const [editing, setEditing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [makingPlaylist, setMakingPlaylist] = useState(false);
  const sp = useSpotify();
  const { features } = useFeatures();
  const [added, setAdded] = useState<number | null>(null);
  // A track being looked for on Soulseek (the search and download dialog).
  const [slsk, setSlsk] = useState<{
    artist: string;
    title: string;
    version: string;
    /** The wish it is, if on the wishlist: the download counts for it. */
    uri?: string;
    watched?: boolean;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const tracks = set.tracklist ?? [];
  const [fetching, setFetching] = useState(false);
  const [chapterNote, setChapterNote] = useState<string | null>(null);

  async function getChapters() {
    setFetching(true);
    setChapterNote(null);
    try {
      onChanged(await setsApi.chapters(set.id));
      setEditing(false);
    } catch (e) {
      setChapterNote(e instanceof Error ? e.message : String(e));
    } finally {
      setFetching(false);
    }
  }
  // A set with no tracklist that hasn't been looked at yet (e.g. saved by an
  // older version): look on its page now instead of asking for a paste.
  useEffect(() => {
    if (!tracks.length && !set.tracklist_checked) void getChapters();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id]);
  const yt = set.platform === "youtube";
  const findQuery = setSearchQuery(set.title);
  const find1001 = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() =>
        open1001({
          query: findQuery,
          target: { kind: "set", setId: set.id, title: set.title },
        })
      }
      title="Search 1001Tracklists for this set (in its own window; sign in once)"
      className="shrink-0 text-sky-300 hover:text-sky-200"
    >
      Find on 1001Tracklists <ExternalLink className="h-3.5 w-3.5" />
    </Button>
  );
  const chaptersButton = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => void getChapters()}
      disabled={fetching}
      title={
        yt
          ? "Read the tracks from the video's chapters (its description's timestamps)"
          : "Read the tracklist from the SoundCloud description"
      }
    >
      {fetching ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <ListMusic className="h-3.5 w-3.5" />
      )}
      {tracks.length
        ? yt
          ? "Refresh from chapters"
          : "Refresh from SoundCloud"
        : yt
          ? "Get chapters from YouTube"
          : "Get tracklist from SoundCloud"}
    </Button>
  );
  const canSeek = !!set.embed;
  function playFrom(at: number) {
    if (player.current?.id !== set.id) player.load(set, { play: true });
    // A just-loaded player needs a moment before it listens.
    window.setTimeout(
      () => player.seek(at),
      player.current?.id === set.id ? 0 : 1500,
    );
  }
  // Which tracks are already in the library or on the wishlist (by name; no
  // Spotify calls). Refreshed when the library changes.
  const [status, setStatus] = useState<
    TrackStatus[] | null
  >(null);
  const loadStatus = () => {
    if (!tracks.length) return setStatus(null);
    const req = preview
      ? setsApi.tracklistStatus(tracks)
      : setsApi.status(set.id);
    req.then(setStatus).catch(() => setStatus(null));
  };
  useEffect(loadStatus, [set.id, set.tracklist_text]);
  // "Remove from wishlist": every wish from this set, after confirming.
  const [wishCount, setWishCount] = useState(0);
  const [clearing, setClearing] = useState<"ask" | "busy" | null>(null);
  const loadWishCount = () => {
    if (preview) return setWishCount(0);
    setsApi
      .wishCount(set.id)
      .then(setWishCount)
      .catch(() => setWishCount(0));
  };
  useEffect(loadWishCount, [set.id, status]);
  async function clearWishes() {
    setClearing("busy");
    try {
      await setsApi.clearWishes(set.id);
    } finally {
      setClearing(null);
      loadWishCount();
      loadStatus();
    }
  }
  useFolderChanges("library", loadStatus);
  // The tracklist scrolls in its own box; "Now playing" brings the track
  // playing now (by its timestamp) into view.
  const listRef = useRef<HTMLOListElement>(null);
  const nowPlaying = player.current?.id === set.id ? player.trackIndex : -1;
  function scrollToNow() {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-row="${nowPlaying}"]`);
    if (!list || !row) return;
    // Within the box only (scrollIntoView would move the whole page too).
    list.scrollTo({
      top: row.offsetTop - list.clientHeight / 2 + row.clientHeight / 2,
      behavior: "smooth",
    });
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto pb-8 pr-5">
      <SetPlayerSlot set={set} />
      <div className="mt-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold leading-snug">{set.title}</h2>
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <PlatformIcon platform={set.platform} />
            {set.author ?? "Unknown"} · {PLATFORM[set.platform]}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!preview && crates && onCreateCrate && (
            <CratePicker
              set={set}
              crates={crates}
              onCreate={onCreateCrate}
              onSet={(ids) =>
                void setsApi
                  .setCrates(set.id, ids)
                  .then(onChanged)
                  .catch(() => {})
              }
            />
          )}
          {preview && (
            <Button size="sm" onClick={onSave}>
              <Plus className="h-4 w-4" /> Save set
            </Button>
          )}
          <Menu
            label="More for this set"
            items={[
              {
                label: `Open on ${PLATFORM[set.platform]}`,
                icon: <ExternalLink />,
                onSelect: () => window.open(set.url, "_blank"),
              },
              !preview && {
                label: "Remove set",
                icon: <Trash2 />,
                danger: true,
                onSelect: () => setConfirming(true),
              },
            ]}
          />
        </div>
      </div>
      {confirming && (
        <div className="mt-2 flex items-center justify-end gap-2 text-xs text-muted-foreground">
          Remove this set from your sets?
          <Button
            size="sm"
            className="bg-red-600 text-white hover:bg-red-600/90"
            onClick={onRemoved}
          >
            Remove
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      )}

      <section className="mt-6">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <ListMusic className="h-4 w-4" /> Tracklist
            </h3>
            {tracks.length > 0 && (
              <p className="truncate pl-6 text-xs text-muted-foreground">
                {tracks.length} tracks
                {set.tracklist_source === "youtube" &&
                  " · from the video's chapters"}
                {set.tracklist_source === "soundcloud" &&
                  " · from the SoundCloud description"}
                {set.tracklist_source === "youtube_comment" &&
                  " · from a YouTube comment"}
                {set.tracklist_source === "pasted" && " · pasted"}
                {fetching && " · reading again…"}
              </p>
            )}
          </div>
          {tracks.length > 0 && !editing && (
            <div className="flex shrink-0 items-center gap-1">
              {nowPlaying >= 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={scrollToNow}
                  title="Scroll the tracklist to the track playing now"
                >
                  <Crosshair className="h-3.5 w-3.5" /> Now playing
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => setImporting(true)}
              >
                <ListPlus className="h-4 w-4" /> Add to wishlist
              </Button>
              <Menu
                label="More for this tracklist"
                items={[
                  set.tracklist_url
                    ? {
                        label: "Open tracklist page",
                        icon: <ExternalLink />,
                        onSelect: () =>
                          isTracklistsUrl(set.tracklist_url)
                            ? open1001({
                                url: set.tracklist_url!,
                                target: {
                                  kind: "set",
                                  setId: set.id,
                                  title: set.title,
                                },
                              })
                            : window.open(set.tracklist_url!, "_blank"),
                      }
                    : !preview && {
                        label: "Find on 1001Tracklists",
                        icon: <ExternalLink />,
                        title:
                          "Search 1001Tracklists for this set (in its own window; sign in once)",
                        onSelect: () =>
                          open1001({
                            query: findQuery,
                            target: { kind: "set", setId: set.id, title: set.title },
                          }),
                      },
                  !preview && {
                    label: yt ? "Read again from chapters" : "Read again from SoundCloud",
                    icon: <RefreshCw />,
                    disabled: fetching,
                    title: yt
                      ? "Read the tracks from the video's chapters (its description's timestamps)"
                      : "Read the tracklist from the SoundCloud description",
                    onSelect: () => void getChapters(),
                  },
                  features.spotify && {
                    label: "Make Spotify playlist",
                    icon: <SpotifyIcon />,
                    disabled: !sp.connected,
                    title: sp.connected
                      ? "Make a Spotify playlist of this set's tracks, in order"
                      : "Connect Spotify (Settings) to make playlists",
                    onSelect: () => setMakingPlaylist(true),
                  },
                  wishCount > 0 && {
                    label: `Take ${wishCount} off wishlist`,
                    icon: <X />,
                    danger: true,
                    disabled: clearing === "busy",
                    title:
                      "Take every track from this set off your wishlist (tracks you already got stay)",
                    onSelect: () => setClearing("ask"),
                  },
                ]}
              />
            </div>
          )}
        </div>
        {clearing === "ask" && (
          <div className="mb-2 flex items-center justify-end gap-2 text-xs text-muted-foreground">
            Take {wishCount} {wishCount === 1 ? "track" : "tracks"} from this
            set off your wishlist?
            <Button
              size="sm"
              className="bg-red-600 text-white hover:bg-red-600/90"
              onClick={() => void clearWishes()}
            >
              Take off
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setClearing(null)}>
              Cancel
            </Button>
          </div>
        )}
        {(tracks.length === 0 || editing) && !preview && (
          <div className="mb-2 flex items-center gap-1">
            {chaptersButton}
            {find1001}
          </div>
        )}
        {chapterNote && (
          <p className="mb-2 text-xs text-amber-300">{chapterNote}</p>
        )}
        {added !== null && (
          <p className="mb-2 text-xs text-sky-300">
            Added {added} to your wishlist.
          </p>
        )}

        {tracks.length === 0 && fetching ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Looking for a tracklist
            on {PLATFORM[set.platform]}…
          </p>
        ) : tracks.length === 0 && preview ? (
          <p className="py-4 text-sm text-muted-foreground">
            No tracklist found on {PLATFORM[set.platform]}. Save the set to add
            one (or find it on 1001Tracklists).
          </p>
        ) : tracks.length === 0 || editing ? (
          <TracklistEditor
            set={set}
            onSaved={(s) => {
              onChanged(s);
              setEditing(false);
            }}
            onCancel={editing ? () => setEditing(false) : undefined}
          />
        ) : (
          <ol
            ref={listRef}
            className="relative max-h-[28rem] space-y-0.5 overflow-auto rounded-md border border-border/60 p-1"
          >
            {tracks.map((t, i) => {
              // Played together with the track before it (a mashup, a "w/"):
              // one number and one timestamp for the moment, shown once.
              const prev = tracks[i - 1];
              const together = !!prev && prev.n === t.n && prev.at === t.at;
              const seekable = t.at !== null && canSeek;
              const st = status?.[i];
              const playingAt =
                player.current?.id === set.id && player.trackIndex >= 0
                  ? tracks[player.trackIndex]
                  : null;
              const playing =
                !!playingAt && playingAt.n === t.n && playingAt.at === t.at;
              return (
                <li
                  key={`${t.n}-${i}`}
                  data-row={i}
                  // The whole row plays from its moment.
                  onClick={seekable ? () => playFrom(t.at!) : undefined}
                  title={seekable ? "Play from here" : undefined}
                  className={cn(
                    "group/row flex items-center gap-3 rounded-md px-2 text-sm",
                    seekable && "cursor-pointer hover:bg-accent/40",
                    together ? "pb-1.5 pt-0" : "py-1.5",
                    playing && "bg-accent/60",
                    playing &&
                      tracks[i + 1]?.n === t.n &&
                      tracks[i + 1]?.at === t.at &&
                      "rounded-b-none",
                    playing && together && "rounded-t-none",
                  )}
                >
                  <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {together ? "" : t.n}
                  </span>
                  {together ? (
                    <span className="w-[4.5rem] shrink-0 px-2 text-xs text-muted-foreground">
                      w/
                    </span>
                  ) : seekable ? (
                    <span className="w-[4.5rem] shrink-0 px-2 text-xs tabular-nums text-sky-300">
                      {clock(t.at!)}
                    </span>
                  ) : (
                    <span className="w-[4.5rem] shrink-0 px-2 text-xs tabular-nums text-muted-foreground">
                      {t.at !== null ? clock(t.at) : ""}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    <span className="text-muted-foreground">{t.artist}</span> -{" "}
                    {t.title}
                    {t.version && (
                      <span className="text-muted-foreground">
                        {" "}
                        ({t.version})
                      </span>
                    )}
                  </span>
                  {st?.owned && (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                      In library
                    </span>
                  )}
                  {!st?.owned && st?.wished && (
                    <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                      On wishlist
                    </span>
                  )}
                  {features.soulseek && !t.id && !st?.owned && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation(); // not the row's "play from here"
                        setSlsk({
                          artist: t.artist,
                          title: t.title,
                          version: t.version ?? "",
                          uri: st?.wish ?? undefined,
                          watched: !!st?.watched,
                        });
                      }}
                      title="Find and download this track on Soulseek"
                      aria-label="Find on Soulseek"
                      className="shrink-0 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {t.id && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation(); // not the row's "play from here"
                        if (isTracklistsUrl(set.tracklist_url))
                          open1001({ url: set.tracklist_url! });
                        else open1001({ query: findQuery });
                      }}
                      title="Check 1001Tracklists: has this been identified?"
                      className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300 hover:bg-amber-500/25"
                    >
                      ID · check
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {importing && set.tracklist_text && (
        <TracklistImport
          initial={{
            text: set.tracklist_text,
            name: set.title,
            // IDs point back to the tracklist page, else the set itself.
            url: set.tracklist_url ?? set.url,
          }}
          onClose={() => setImporting(false)}
          onAdded={(n) => {
            setAdded(n);
            loadStatus();
          }}
        />
      )}
      {slsk && (
        <SoulseekSearch
          want={slsk}
          watched={slsk.watched}
          onWatchChange={loadStatus}
          onClose={() => {
            setSlsk(null);
            loadStatus();
          }}
        />
      )}
      {makingPlaylist && set.tracklist_text && (
        <TracklistImport
          initial={{ text: set.tracklist_text, name: set.title }}
          playlist={{
            name: set.title,
            description: [
              `Tracks from ${set.title} (${PLATFORM[set.platform]}): ${set.url}`,
              set.tracklist_url && `Tracklist: ${set.tracklist_url}`,
              "Made with dj-agent-test.",
            ]
              .filter(Boolean)
              .join(" · "),
          }}
          onClose={() => setMakingPlaylist(false)}
          onAdded={() => {}}
        />
      )}
    </div>
  );
}

/** YouTube and SoundCloud sets the user keeps to listen back to. */
export function SetsView() {
  const [sets, setSets] = useState<SavedSet[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A set asked for from elsewhere (a track's "Seen in sets"): select it, and
  // play from that moment.
  useEffect(() => {
    const take = () => {
      const want = takePendingSet();
      if (!want) return;
      setSelected(want.id);
      const set = sets?.find((x) => x.id === want.id);
      if (set && want.at !== null) {
        if (player.current?.id !== set.id) player.load(set, { play: true });
        window.setTimeout(
          () => player.seek(want.at!),
          player.current?.id === set.id ? 0 : 1500,
        );
      }
    };
    if (sets) take();
    window.addEventListener(OPEN_SET, take);
    return () => window.removeEventListener(OPEN_SET, take);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets]);

  const [crates, setCrates] = useState<Crate[]>([]);
  useEffect(() => {
    const reload = () =>
      void setsApi
        .withCrates()
        .then((r) => {
          setSets(r.sets);
          setCrates(r.crates);
        })
        .catch(() => {});
    window.addEventListener(SETS_CHANGED, reload);
    return () => window.removeEventListener(SETS_CHANGED, reload);
  }, []);

  useEffect(() => {
    setsApi
      .withCrates()
      .then(({ sets: all, crates }) => {
        setSets(all);
        setCrates(crates);
        setSelected((cur) => cur ?? player.current?.id ?? all[0]?.id ?? null);
      })
      .catch((e) => setError(String(e)));
  }, []);

  // How the list is organised: which crate, grouped and sorted how (kept).
  const [view, setView] = useState<CrateView>(ALL);
  const [groupBy, setGroupBy] = useState<GroupBy>(
    () => (localStorage.getItem("sets.groupBy") as GroupBy) || "none",
  );
  const [sortBy, setSortBy] = useState<SortBy>(
    () => (localStorage.getItem("sets.sortBy") as SortBy) || "added",
  );
  useEffect(() => localStorage.setItem("sets.groupBy", groupBy), [groupBy]);
  useEffect(() => localStorage.setItem("sets.sortBy", sortBy), [sortBy]);

  async function createCrate(name: string): Promise<Crate | null> {
    try {
      const crate = await setsApi.addCrate(name);
      setCrates((cur) =>
        cur.some((c) => c.id === crate.id) ? cur : [...cur, crate],
      );
      return crate;
    } catch (e) {
      setError(String(e));
      return null;
    }
  }
  async function renameCrate(id: string, name: string) {
    try {
      const crate = await setsApi.renameCrate(id, name);
      setCrates((cur) => cur.map((c) => (c.id === id ? crate : c)));
    } catch (e) {
      setError(String(e));
    }
  }
  async function removeCrate(id: string) {
    try {
      await setsApi.removeCrate(id);
      setCrates((cur) => cur.filter((c) => c.id !== id));
      setSets(
        (cur) =>
          cur?.map((s) => ({
            ...s,
            crates: (s.crates ?? []).filter((c) => c !== id),
          })) ?? null,
      );
      setView(ALL);
    } catch (e) {
      setError(String(e));
    }
  }

  const [results, setResults] = useState<YouTubeResult[] | null>(null);
  // A For you suggestion opened without saving it.
  const [previewSet, setPreviewSet] = useState<SavedSet | null>(null);
  // Where to go back to from a set opened without saving it.
  const [previewFrom, setPreviewFrom] = useState<string | null>(null);
  // Open a set's page without saving it (a suggestion, a search result, a
  // pasted link); `play` starts it too. Already saved: its own page.
  async function openSuggestion(url: string, play = false) {
    setError(null);
    try {
      const { set, saved } = await setsApi.preview(url);
      if (saved) {
        setSelected(saved);
      } else {
        setPreviewFrom(selected === PREVIEW ? previewFrom : selected);
        setPreviewSet(set);
        setSelected(PREVIEW);
      }
      if (play) player.load(set, { play: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const [searched, setSearched] = useState("");
  const isLink = (text: string) =>
    /^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be|soundcloud\.com)\//i.test(
      text.trim(),
    ) || /^https?:\/\//i.test(text.trim());

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!link.trim()) return;
    if (!isLink(link)) return void search(link);
    await save(link);
  }

  // Listen first, save later: plays in the player bar without saving.
  // Play: the set's page, playing, without saving it.
  const listen = (url: string) => openSuggestion(url, true);

  async function search(q: string) {
    setAdding(true);
    setError(null);
    try {
      setResults(await setsApi.search(q));
      setSearched(q.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  }

  async function save(url: string) {
    setAdding(true);
    setError(null);
    try {
      const { set } = await setsApi.add(url);
      setSets((cur) =>
        cur?.some((s) => s.id === set.id) ? cur : [set, ...(cur ?? [])],
      );
      setSelected(set.id);
      setLink("");
      setResults(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  }

  const player = useSetPlayer();

  async function remove(id: string) {
    if (player.current?.id === id) player.close();
    try {
      await setsApi.remove(id);
      setSets((cur) => cur?.filter((s) => s.id !== id) ?? null);
      setSelected((cur) => (cur === id ? null : cur));
    } catch (e) {
      setError(String(e));
    }
  }

  const current = sets?.find((s) => s.id === selected) ?? null;
  const [confirmId, setConfirmId] = useState<string | null>(null);

  async function favorite(set: SavedSet) {
    try {
      const updated = await setsApi.favorite(set.id, !set.favorite);
      // Favourites first, then newest: keep the list in that order.
      setSets(
        (cur) =>
          (cur?.map((x) => (x.id === updated.id ? updated : x)) ?? null)?.sort(
            (a, b) =>
              Number(!!b.favorite) - Number(!!a.favorite) ||
              b.added_at - a.added_at,
          ) ?? null,
      );
    } catch (e) {
      setError(String(e));
    }
  }
  // Filter: every word in the title, uploader, or an artist in its tracklist.
  const [setFilter, setSetFilter] = useState("");
  const words = setFilter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = sets?.filter(
    (s) =>
      !words.length ||
      words.every((w) =>
        [s.title, s.author ?? "", ...(s.tracklist ?? []).map((t) => t.artist)]
          .join(" ")
          .toLowerCase()
          .includes(w),
      ),
  );
  const inView = (matching ?? []).filter((s) =>
    view === ALL
      ? true
      : view === FAVOURITES
        ? s.favorite
        : s.crates?.includes(view),
  );
  const sorted = sortSets(inView, sortBy);
  // Favourites keep their own section at the top of the plain list.
  const plain = groupBy === "none" && view === ALL;
  const favorites = plain ? sorted.filter((s) => s.favorite) : [];
  const groups = groupSets(
    plain ? sorted.filter((s) => !s.favorite) : sorted,
    groupBy,
  );
  // Sets partway through, most recently played first (the full list only).
  const resume =
    view === ALL && !words.length
      ? sortSets((sets ?? []).filter(inProgress), "played").slice(0, 3)
      : [];
  const heading = (text: string, count?: number) => (
    <div className="flex items-baseline gap-1.5 px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">
      {text}
      {count !== undefined && (
        <span className="font-normal normal-case tracking-normal">{count}</span>
      )}
    </div>
  );

  const setRow = (s: SavedSet) => (
    <li key={s.id} className="group relative">
      <button
        onClick={() => setSelected(s.id)}
        className={cn(
          "flex w-full items-center gap-3 rounded-md p-2 pr-16 text-left",
          s.id === selected ? "bg-accent" : "hover:bg-accent/50",
        )}
      >
        <span className="relative shrink-0">
          {s.image ? (
            <img
              src={s.image}
              alt=""
              // One size for every set (YouTube 16:9, SoundCloud square art
              // cropped to fit), so the list lines up.
              className="h-10 w-[4.5rem] rounded object-cover"
            />
          ) : (
            <span className="block h-10 w-[4.5rem] rounded bg-muted" />
          )}
          <span className="absolute -bottom-1 -right-1 rounded bg-background p-0.5">
            <PlatformIcon platform={s.platform} className="h-3 w-3" />
          </span>
        </span>
        <div className="min-w-0">
          <div className="line-clamp-2 text-sm leading-snug">{s.title}</div>
          <div className="truncate text-xs text-muted-foreground">
            {s.author ?? PLATFORM[s.platform]}
            {s.tracklist ? ` · ${s.tracklist.length} tracks` : ""}
            {inProgress(s) ? ` · ${clock(s.position ?? 0)} in` : ""}
          </div>
        </div>
      </button>
      <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
        {confirmId === s.id ? (
          <>
            <button
              onClick={() => {
                setConfirmId(null);
                void remove(s.id);
              }}
              className="rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-medium text-white hover:bg-red-600/90"
            >
              Delete
            </button>
            <button
              onClick={() => setConfirmId(null)}
              aria-label="Cancel"
              title="Keep it"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => void favorite(s)}
              title={s.favorite ? "Remove from favourites" : "Favourite"}
              aria-label={s.favorite ? "Unfavourite" : "Favourite"}
              className={cn(
                "rounded p-1 hover:bg-accent",
                s.favorite
                  ? "text-amber-300"
                  : "text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
              )}
            >
              <Star className={cn("h-4 w-4", s.favorite && "fill-current")} />
            </button>
            <button
              onClick={() => setConfirmId(s.id)}
              title="Delete this set"
              aria-label="Delete"
              className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </li>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start justify-between gap-6 px-8 pb-4 pt-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Sets</h1>
          <p className="text-sm text-muted-foreground">
            Mixes and live sets to come back to.
          </p>
        </div>
        <form onSubmit={add} className="flex w-full max-w-md gap-2">
          <Input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="Search YouTube, or paste a YouTube / SoundCloud link"
          />
          <Button type="submit" disabled={adding || !link.trim()}>
            {adding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isLink(link) ? (
              <Plus className="h-4 w-4" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            {isLink(link) || !link.trim() ? "Save" : "Search"}
          </Button>
          {isLink(link) && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void listen(link)}
              title="Play without saving"
            >
              <Play className="h-4 w-4" /> Play
            </Button>
          )}
        </form>
      </header>
      {results && (
        <section className="mx-8 mb-4 max-h-[22rem] overflow-auto rounded-lg border border-border bg-card/60 p-2">
          <div className="mb-1 flex items-center justify-between px-2 pt-1">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <PlatformIcon platform="youtube" /> YouTube results for “
              {searched}”
            </h2>
            <button
              onClick={() => setResults(null)}
              title="Close the results"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {results.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground">
              Nothing found.
            </p>
          )}
          <ul className="space-y-0.5">
            {results.map((r) => {
              const saved = sets?.find(
                (s) => s.platform === "youtube" && s.key === r.id,
              );
              return (
                <li
                  key={r.id}
                  className="flex items-center gap-3 rounded-md p-2 hover:bg-accent/50"
                >
                  <button
                    onClick={() => void listen(r.url)}
                    title="Play without saving"
                    className="group relative h-10 w-[4.5rem] shrink-0 overflow-hidden rounded bg-muted"
                  >
                    {r.image && (
                      <img
                        src={r.image}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                      <Play className="h-4 w-4 text-white" />
                    </span>
                  </button>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 text-sm">{r.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {r.channel}
                      {r.published &&
                        ` · ${new Date(r.published).getFullYear()}`}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void listen(r.url)}
                    title="Play without saving"
                  >
                    <Play className="h-3.5 w-3.5" /> Play
                  </Button>
                  {saved ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelected(saved.id)}
                    >
                      Saved
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={adding}
                      onClick={() => void save(r.url)}
                    >
                      <Plus className="h-3.5 w-3.5" /> Save
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {error && <p className="px-8 pb-2 text-sm text-red-300">{error}</p>}

      <div className="flex min-h-0 flex-1 gap-6 px-8">
        <aside className="-ml-1 w-[19.25rem] shrink-0 overflow-auto pb-6 pl-1 pr-3 pt-1">
          <button
            onClick={() => setSelected(FOR_YOU)}
            className={cn(
              "mb-2 flex w-full items-center gap-3 rounded-md p-2 text-left",
              selected === FOR_YOU ? "bg-accent" : "hover:bg-accent/50",
            )}
          >
            <span className="flex h-10 w-[4.5rem] shrink-0 items-center justify-center rounded bg-sky-500/15">
              <Sparkles className="h-5 w-5 text-sky-300" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium">For you</span>
              <span className="block truncate text-xs text-muted-foreground">
                Sets by your artists
              </span>
            </span>
          </button>
          {!!sets?.length && (
            <>
              <SearchInput
                value={setFilter}
                onChange={setSetFilter}
                placeholder="Filter sets or artists"
                size="sm"
                className="mb-2"
              />
              <CrateBar
                crates={crates}
                sets={sets}
                view={view}
                onView={setView}
                onCreate={(name) =>
                  void createCrate(name).then((c) => c && setView(c.id))
                }
                onRename={(id, name) => void renameCrate(id, name)}
                onRemove={(id) => void removeCrate(id)}
              />
              <ListOptions
                group={groupBy}
                sort={sortBy}
                onGroup={setGroupBy}
                onSort={setSortBy}
              />
            </>
          )}
          {!!sets?.length && inView.length === 0 && (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              {words.length
                ? "No saved sets match."
                : view === FAVOURITES
                  ? "No favourites yet: star a set to keep it here."
                  : "No sets in this crate yet. Open a set and use its Crate button to add it."}
            </p>
          )}
          {sets === null && !error && <ListSkeleton rows={5} />}
          {sets?.length === 0 && (
            <div className="flex flex-col items-center gap-2 pt-16 text-center text-sm text-muted-foreground">
              <Radio className="h-8 w-8" />
              Paste a link to a set on YouTube or SoundCloud to keep it here.
            </div>
          )}
          {resume.length > 0 && (
            <>
              {heading("Continue listening")}
              <ul className="mb-3 space-y-1">{resume.map(setRow)}</ul>
            </>
          )}
          {favorites.length > 0 && (
            <>
              {heading("Favourites")}
              <ul className="mb-3 space-y-1">{favorites.map(setRow)}</ul>
            </>
          )}
          {groups.map((g) =>
            g.sets.length === 0 ? null : (
              <div key={g.key} className="mb-3">
                {g.label
                  ? heading(g.label, g.sets.length)
                  : (favorites.length > 0 || resume.length > 0) &&
                    heading("All sets")}
                <ul className="space-y-1">{g.sets.map(setRow)}</ul>
              </div>
            ),
          )}
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          {selected === PREVIEW && previewSet ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <button
                onClick={() => setSelected(previewFrom)}
                className="mb-2 flex items-center gap-1 self-start rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                ← Back{previewFrom === FOR_YOU ? " to For you" : ""}
              </button>
              <SetDetail
                key={previewSet.id}
                set={previewSet}
                onChanged={() => {}}
                onRemoved={() => {}}
                onSave={() => void save(previewSet.url)}
              />
            </div>
          ) : selected === FOR_YOU ? (
            <ForYouView
              onOpen={(url) => void openSuggestion(url)}
              onListen={(url) => void listen(url)}
              onSave={(url) => void save(url)}
              savedIds={
                new Set(
                  (sets ?? [])
                    .filter((x) => x.platform === "youtube")
                    .map((x) => x.key),
                )
              }
            />
          ) : current ? (
            <SetDetail
              key={current.id}
              set={current}
              onChanged={(s) =>
                setSets(
                  (cur) => cur?.map((x) => (x.id === s.id ? s : x)) ?? null,
                )
              }
              onRemoved={() => void remove(current.id)}
              crates={crates}
              onCreateCrate={createCrate}
            />
          ) : (
            sets &&
            sets.length > 0 && (
              <p className="pt-10 text-center text-sm text-muted-foreground">
                Pick a set to listen to it.
              </p>
            )
          )}
        </section>
      </div>
    </div>
  );
}
