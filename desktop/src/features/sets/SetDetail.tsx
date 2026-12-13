// One set's page: its player, details, crates and tracklist (play from a
// track, add to the wishlist, find on Soulseek).
import { setSearchQuery } from "@/features/sets/setQuery";
import { useFeatures } from "@/lib/useFeatures";
import { Crosshair, ExternalLink, ListMusic, ListPlus, Loader2, Plus, Trash2, X, RefreshCw, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { clock } from "@/lib/clock";
import { SetPlayerSlot, useSetPlayer } from "@/features/sets/SetPlayer";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { TracklistImport } from "@/features/wishlist/TracklistImport";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { CratePicker } from "@/features/sets/SetCrates";
import { type Crate, type SavedSet, type TrackStatus, setsApi } from "@/features/sets/api";
import { isTracklistsUrl, open1001 } from "@/features/tracklists/api";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { useSpotify } from "@/features/spotify/useSpotify";
import { cn } from "@/lib/utils";
import { TracklistEditor } from "@/features/sets/TracklistEditor";

export const PLATFORM = { youtube: "YouTube", soundcloud: "SoundCloud" } as const;

export function SetDetail({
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
