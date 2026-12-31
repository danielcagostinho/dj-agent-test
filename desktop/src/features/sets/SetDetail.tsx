// One set's page: its player, details, crates and tracklist (play from a
// track, add to the wishlist, find on Soulseek).
import { setSearchQuery } from "@/features/sets/setQuery";
import { useFeatures } from "@/lib/useFeatures";
import {
  Crosshair,
  ExternalLink,
  ListMusic,
  ListPlus,
  Loader2,
  Plus,
  Trash2,
  X,
  Download,
  Library as LibraryIcon,
  Link2,
  PenLine,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { clock } from "@/lib/clock";
import { SetPlayerSlot, useSetPlayer } from "@/features/sets/SetPlayer";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import {
  SetDownload,
  type SetDownloadTrack,
} from "@/features/soulseek/SetDownload";
import { BuyMenu } from "@/features/stores/BuyMenu";
import { openInLibrary } from "@/features/library/openInLibrary";
import { rekordboxApi } from "@/features/rekordbox/api";
import { TracklistImport } from "@/features/wishlist/TracklistImport";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { CratePicker } from "@/features/sets/SetCrates";
import {
  type Crate,
  type SavedSet,
  type TracklistSource,
  type TrackStatus,
  setsApi,
} from "@/features/sets/api";
import { isTracklistsUrl, open1001 } from "@/features/tracklists/api";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { cn } from "@/lib/utils";
import { TracklistEditor } from "@/features/sets/TracklistEditor";
import { LinkTrack } from "@/features/sets/LinkTrack";
import {
  DownloadChip,
  inFlight,
  transferFor,
  useTransferList,
} from "@/features/soulseek/transfers";
import { openDownloads } from "@/features/soulseek/api";
import {
  sourceLabel,
  TracklistSources,
} from "@/features/sets/TracklistSources";
import { tagClass } from "@/components/ui/tag";

export const PLATFORM = {
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  apple: "Apple Music",
  "1001": "1001Tracklists",
} as const;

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
  const transfers = useTransferList();
  // Editing the shown tracklist, or writing one from scratch: either way it's
  // saved as the user's own.
  const [editing, setEditing] = useState<"edit" | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const { features } = useFeatures();
  const [added, setAdded] = useState<number | null>(null);
  // Sent to Rekordbox: a playlist of its owned tracks in the app's file for
  // Rekordbox to import (Settings → Rekordbox).
  const [inRekordbox, setInRekordbox] = useState(false);
  const [rbNote, setRbNote] = useState<string | null>(null);
  useEffect(() => {
    if (preview) return;
    rekordboxApi
      .status()
      .then((s) => setInRekordbox(s.import.sets.includes(set.id)))
      .catch(() => {});
  }, [preview, set.id]);
  async function sendToRekordbox(on: boolean) {
    setRbNote(null);
    try {
      const r = await rekordboxApi.sendSet(set.id, on);
      setInRekordbox(on);
      const list = r.playlists?.find(
        (p) => p.name === (r.set_names?.[set.id] ?? set.title),
      );
      const n = list?.tracks ?? 0;
      const gaps = [
        list?.missing && `${list.missing} not downloaded yet`,
        list?.ids && `${list.ids} ${list.ids === 1 ? "ID" : "IDs"}`,
      ].filter(Boolean);
      const what = r.missing
        ? `the set's ${n} ${n === 1 ? "track" : "tracks"}${gaps.length ? `: ${gaps.join(", ")}, marked [Missing] and [ID]` : ""}`
        : `the ${n} ${n === 1 ? "track" : "tracks"} you own`;
      setRbNote(
        on
          ? `Sent: a playlist of ${what}. In Rekordbox, refresh rekordbox xml to see it (set it up once in Settings → Rekordbox).`
          : "No longer sent to Rekordbox (a playlist already imported there stays).",
      );
    } catch (e) {
      setRbNote(
        `Couldn’t write the playlist: ${e instanceof Error ? e.message : e}`,
      );
    }
  }
  // A track being looked for on Soulseek (the search and download dialog).
  const [slsk, setSlsk] = useState<{
    artist: string;
    title: string;
    version: string;
    /** The wish it is, if on the wishlist: the download counts for it. */
    uri?: string;
    watched?: boolean;
    setId?: string;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  // "Download set": the tracks not yet got, as they were when it opened (its
  // downloads then change what's left to get).
  const [downloadingSet, setDownloadingSet] = useState<{
    tracks: SetDownloadTrack[];
    leftOut: string[];
  } | null>(null);
  const tracks = set.tracklist ?? [];
  const [looking, setLooking] = useState(false);
  const [sourceNote, setSourceNote] = useState<string | null>(null);

  async function lookAgain() {
    setLooking(true);
    setSourceNote(null);
    try {
      onChanged(await setsApi.refreshSources(set.id));
    } catch (e) {
      setSourceNote(e instanceof Error ? e.message : String(e));
    } finally {
      setLooking(false);
    }
  }
  async function pickSource(source: TracklistSource) {
    setSourceNote(null);
    setEditing(null);
    try {
      onChanged(await setsApi.selectSource(set.id, source));
    } catch (e) {
      setSourceNote(e instanceof Error ? e.message : String(e));
    }
  }
  // Other testers' versions of this set's tracklist, as sources (quietly:
  // offline or signed out, the set stays as it is).
  useEffect(() => {
    if (preview) return;
    setsApi
      .shared(set.id)
      .then((r) => !r.shared_error && onChanged(r.set))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id]);
  // Match the shown tracklist's rows to the exact tracks on Deezer (from the
  // cache every tester shares, then Deezer itself), whenever it changes.
  const [matching, setMatching] = useState(false);
  useEffect(() => {
    if (preview || !set.tracklist_text) return;
    let stale = false;
    setMatching(true);
    setsApi
      .autoLink(set.id)
      .then((s) => !stale && onChanged(s))
      .catch(() => {})
      .finally(() => !stale && setMatching(false));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id, set.tracklist_text]);
  // The row being linked to a catalogue track (its index in the tracklist).
  const [linking, setLinking] = useState<number | null>(null);
  // A set whose page hasn't been looked at for its tracklists yet (e.g. saved
  // by an older version): look now, once.
  useEffect(() => {
    if (!preview && !set.sources_checked) void lookAgain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id]);
  const findQuery = setSearchQuery(set.title);
  const find1001 = () =>
    open1001({
      query: findQuery,
      target: { kind: "set", setId: set.id, title: set.title },
    });
  const source = set.tracklist_source ?? null;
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
  // catalogue calls). Refreshed when the library changes.
  const [status, setStatus] = useState<TrackStatus[] | null>(null);
  const loadStatus = () => {
    if (!tracks.length) return setStatus(null);
    const req = preview
      ? setsApi.tracklistStatus(tracks)
      : setsApi.status(set.id);
    req.then(setStatus).catch(() => setStatus(null));
  };
  // Linking a row changes which track it is, so its status too.
  const linkedUris = tracks.map((t) => t.link?.uri ?? "").join();
  useEffect(loadStatus, [set.id, set.tracklist_text, linkedUris]);
  // The tracks "Download set" looks for: not IDs, not already got or on their
  // way, each song once; and why the rest are left out.
  const toDownload = useMemo(() => {
    const get: SetDownloadTrack[] = [];
    const seen = new Set<string>();
    let owned = 0;
    let staged = 0;
    let ids = 0;
    let coming = 0;
    tracks.forEach((t, i) => {
      const st = status?.[i];
      const tr = transferFor(transfers.items, t);
      if (t.id) ids++;
      else if (st?.owned) owned++;
      else if (st?.staged) staged++;
      else if (tr && (inFlight(tr) || tr.state === "arrived")) coming++;
      else {
        const k = [t.artist, t.title, t.version ?? ""].join("|").toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        get.push({
          n: t.n,
          artist: t.artist,
          title: t.title,
          version: t.version ?? "",
          uri: st?.wish ?? undefined,
        });
      }
    });
    const leftOut = [
      owned && `${owned} in your library`,
      staged && `${staged} in Staging`,
      coming && `${coming} already downloading`,
      ids && `${ids} ${ids === 1 ? "ID" : "IDs"}`,
    ].filter((x): x is string => !!x);
    return { tracks: get, leftOut };
  }, [tracks, status, transfers.items]);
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
                onSelect: () =>
                  set.platform === "1001"
                    ? open1001({ url: set.tracklist_url ?? set.url })
                    : window.open(set.url, "_blank"),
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
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirming(false)}
          >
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
                {source && ` · ${sourceLabel(set, source)}`}
                {looking && " · looking again…"}
                {matching && " · matching on Deezer…"}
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
              {!preview && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditing("edit")}
                  title={
                    source === "custom"
                      ? "Edit your tracklist"
                      : "Edit this tracklist (saved as your own; this one stays)"
                  }
                >
                  <PenLine className="h-3.5 w-3.5" /> Edit
                </Button>
              )}
              {features.soulseek && status && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!toDownload.tracks.length}
                  onClick={() => setDownloadingSet(toDownload)}
                  title={
                    toDownload.tracks.length
                      ? `Find the best file for the ${toDownload.tracks.length} ${toDownload.tracks.length === 1 ? "track" : "tracks"} you don't have, and download the ones you keep ticked`
                      : "You have every track in this set (or it's on its way)"
                  }
                >
                  <Download className="h-4 w-4" /> Download set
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
                    : null,
                  !preview && {
                    label: inRekordbox
                      ? "Stop sending to Rekordbox"
                      : "Send to Rekordbox",
                    icon: <ListMusic />,
                    title: inRekordbox
                      ? "Leave this set out of the app's playlists for Rekordbox"
                      : "Add a playlist of this set's tracks you own to the app's playlists for Rekordbox",
                    onSelect: () => void sendToRekordbox(!inRekordbox),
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
        {rbNote && (
          <div className="mb-2 flex items-start justify-end gap-2 text-xs text-muted-foreground">
            <span className="max-w-xl text-right">{rbNote}</span>
            <button
              onClick={() => setRbNote(null)}
              title="Dismiss"
              className="shrink-0 rounded p-0.5 hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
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
        {!preview && (
          <div className="mb-2">
            <TracklistSources
              set={set}
              looking={looking}
              onPick={(src) => void pickSource(src)}
              onFind1001={find1001}
              onWriteOwn={() => setEditing("new")}
              // Writing or editing one: "Your own" is the one shown.
              writing={!!editing}
              onLookAgain={() => void lookAgain()}
            />
          </div>
        )}
        {sourceNote && (
          <p className="mb-2 text-xs text-amber-300">{sourceNote}</p>
        )}
        {added !== null && (
          <p className="mb-2 text-xs text-sky-300">
            Added {added} to your wishlist.
          </p>
        )}

        {editing ? (
          <TracklistEditor
            set={set}
            initial={editing === "edit" ? (set.tracklist_text ?? "") : ""}
            note={
              editing === "edit" && source && source !== "custom"
                ? `Your changes are saved as Your own. The ${sourceLabel(set, source)} tracklist stays, to switch back to.`
                : null
            }
            onSaved={(s) => {
              onChanged(s);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : tracks.length === 0 && looking ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Looking for a tracklist
            on {PLATFORM[set.platform]}…
          </p>
        ) : tracks.length === 0 && preview ? (
          <p className="py-4 text-sm text-muted-foreground">
            No tracklist found on {PLATFORM[set.platform]}. Save the set to add
            one (or find it on 1001Tracklists).
          </p>
        ) : tracks.length === 0 ? (
          <p className="rounded-md border border-dashed border-border/60 px-4 py-6 text-center text-sm text-muted-foreground">
            No tracklist yet. Find it on 1001Tracklists, or write your own.
          </p>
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
              // A download started for this track (from here or elsewhere).
              const tr = features.soulseek
                ? transferFor(transfers.items, t)
                : undefined;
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
                    <span
                      className={cn(
                        "w-[4.5rem] shrink-0 px-2 text-xs tabular-nums text-muted-foreground",
                        t.listed_at !== undefined &&
                          "line-through decoration-amber-300/60",
                      )}
                      title={
                        t.listed_at !== undefined
                          ? "This time is out of order with the rest of the tracklist (likely a typo), so it isn't used. Edit the tracklist to fix it."
                          : undefined
                      }
                    >
                      {t.at !== null
                        ? clock(t.at)
                        : t.listed_at !== undefined
                          ? clock(t.listed_at)
                          : ""}
                    </span>
                  )}
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={
                      t.link
                        ? `Linked to ${t.link.name} by ${t.link.artist}${t.link.album ? ` (${t.link.album})` : ""}. The tracklist says: ${t.line}`
                        : undefined
                    }
                  >
                    <span className="text-muted-foreground">{t.artist}</span> -{" "}
                    {t.title}
                    {t.version && (
                      <span className="text-muted-foreground">
                        {" "}
                        ({t.version})
                      </span>
                    )}
                  </span>
                  {!preview && t.key && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation(); // not the row's "play from here"
                        setLinking(i);
                      }}
                      title={
                        t.link_auto
                          ? "Matched to this track on Deezer automatically: click to check or change it"
                          : t.link
                            ? "Linked to the exact track: change or unlink it"
                            : "Link to the exact track (shared with other testers)"
                      }
                      aria-label={t.link ? "Change link" : "Link to a track"}
                      className={cn(
                        "shrink-0 rounded p-1 hover:bg-accent",
                        t.link_auto
                          ? "text-sky-300/40 hover:text-sky-200"
                          : t.link
                            ? "text-sky-300 hover:text-sky-200"
                            : "text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100",
                      )}
                    >
                      <Link2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {/* Fixed slots, so tags line up whether or not a row
                      has a download button. */}
                  <span className="flex w-32 shrink-0 justify-end">
                    {tr && (inFlight(tr) || tr.state === "arrived") ? (
                      <DownloadChip t={tr} onOpen={openDownloads} />
                    ) : (
                      <>
                        {st?.owned && (
                          <span className={tagClass("emerald")}>
                            In library
                          </span>
                        )}
                        {!st?.owned && st?.staged && (
                          <span
                            title="Downloaded: in Staging, waiting for you to add it to your library"
                            className={tagClass("amber")}
                          >
                            In Staging
                          </span>
                        )}
                        {!st?.owned && !st?.staged && st?.wished && (
                          <span className={tagClass("sky")}>On wishlist</span>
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
                            className={tagClass(
                              "amber",
                              "font-semibold uppercase hover:bg-amber-500/25",
                            )}
                          >
                            ID · check
                          </button>
                        )}
                      </>
                    )}
                  </span>
                  <span className="flex w-7 shrink-0 justify-center">
                    {st?.owned && st.path && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation(); // not the row's "play from here"
                          openInLibrary(st.path!);
                        }}
                        title="Show this track in your library"
                        aria-label="Show in Library"
                        className="shrink-0 rounded p-1 text-emerald-300/80 opacity-0 hover:bg-accent hover:text-emerald-200 focus-visible:opacity-100 group-hover/row:opacity-100"
                      >
                        <LibraryIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {features.soulseek &&
                      !t.id &&
                      !st?.owned &&
                      !st?.staged && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation(); // not the row's "play from here"
                            setSlsk({
                              artist: t.artist,
                              title: t.title,
                              version: t.version ?? "",
                              uri: st?.wish ?? undefined,
                              watched: !!st?.watched,
                              setId: preview ? undefined : set.id,
                            });
                          }}
                          title="Find and download this track on Soulseek"
                          aria-label="Find on Soulseek"
                          className="shrink-0 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                  </span>
                  {features.stores && (
                    <span
                      className="flex w-7 shrink-0 justify-center"
                      // Not the row's "play from here".
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!t.id && !st?.owned && !st?.staged && (
                        <BuyMenu
                          track={{
                            artist: t.artist,
                            title: t.title,
                            version: t.version,
                          }}
                          triggerClassName="h-6 min-w-6 opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100 [&_svg]:h-3.5 [&_svg]:w-3.5"
                        />
                      )}
                    </span>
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
      {linking !== null && tracks[linking]?.key && (
        <LinkTrack
          line={tracks[linking].line}
          query={
            tracks[linking].link
              ? `${tracks[linking].artist} ${tracks[linking].title}`
              : [tracks[linking].artist, tracks[linking].title]
                  .filter((x) => x && x.toUpperCase() !== "ID")
                  .join(" ")
          }
          linked={tracks[linking].link}
          onPick={async (track) =>
            onChanged(
              await setsApi.linkRow(set.id, tracks[linking].key!, track),
            )
          }
          onUnlink={async () =>
            onChanged(await setsApi.linkRow(set.id, tracks[linking].key!, null))
          }
          onClose={() => setLinking(null)}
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
      {downloadingSet && (
        <SetDownload
          tracks={downloadingSet.tracks}
          leftOut={downloadingSet.leftOut}
          setId={preview ? undefined : set.id}
          setTitle={set.title}
          onClose={() => {
            setDownloadingSet(null);
            loadStatus();
          }}
        />
      )}
    </div>
  );
}
