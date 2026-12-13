import { useFeatures } from "@/lib/useFeatures";
import {
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { ReportProblem } from "@/features/feedback/ReportProblem";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type ArtistRef, type SpotifyArtist, type SpotifyPlaylist, type SpotifyTrack, SpotifyApiError, openInSpotify, spotify, spotifyLimitText } from "@/features/spotify/api";
import { api } from "@/lib/api";
import { Cover, TrackRow, WishButton } from "@/features/search/SpotifyParts";
import { AlbumPage, ArtistPage, prefetchArtist } from "@/features/search/Artist";
import { useSpotify } from "@/features/spotify/useSpotify";
import { useWishlist } from "@/features/wishlist/useWishlist";
import { cn } from "@/lib/utils";

// ---- cache + prefetch --------------------------------------------------------
// Playlist tracks are cached for the session so opening a playlist is instant;
// a cached one is shown at once and quietly refreshed. A few playlists, and any
// hovered one, are fetched ahead of time, gently: Spotify's rate limit is shared
// across the developer's whole account.

const PREFETCH_FIRST = 6;
const PREFETCH_GAP_MS = 300;

const trackCache = new Map<string, SpotifyTrack[]>();
const inflight = new Map<string, Promise<SpotifyTrack[]>>();
let playlistCache: SpotifyPlaylist[] | null = null;
let prefetchPausedUntil = 0;

function fetchTracks(id: string): Promise<SpotifyTrack[]> {
  const pending = inflight.get(id);
  if (pending) return pending;
  const p = spotify
    .tracks(id)
    .then((tracks) => {
      trackCache.set(id, tracks);
      return tracks;
    })
    .finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

async function prefetch(ids: string[]) {
  for (const id of ids) {
    if (Date.now() < prefetchPausedUntil) return;
    if (trackCache.has(id) || inflight.has(id)) continue;
    try {
      await fetchTracks(id);
    } catch (e) {
      if (e instanceof SpotifyApiError && e.status === 429) {
        prefetchPausedUntil = Date.now() + 30_000;
        return;
      }
      // Not readable (someone else's playlist) or a blip: the detail view says why.
    }
    await new Promise((r) => setTimeout(r, PREFETCH_GAP_MS));
  }
}

function clearSpotifyCache() {
  trackCache.clear();
  inflight.clear();
  playlistCache = null;
}

function message(e: unknown): string {
  if (e instanceof SpotifyApiError) {
    const limit = spotifyLimitText(e);
    if (limit) return limit;
    if (e.status === 403 || e.status === 404)
      return "Spotify only shares the tracks of playlists you own or collaborate on.";
    return e.message;
  }
  return String(e);
}

/** Spotify allows blank playlist names; show something rather than an empty row. */
function PlaylistName({ name }: { name: string | null }) {
  return name ? (
    <>{name}</>
  ) : (
    <span className="italic text-muted-foreground">Untitled playlist</span>
  );
}

/** Search Spotify and add results to the open playlist. */
function AddTracks({
  playlist,
  existing,
  onAdded,
}: {
  playlist: SpotifyPlaylist;
  existing: Set<string>;
  onAdded: () => void;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SpotifyTrack[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setErr(null);
    setBusy("search");
    try {
      setHits(await spotify.searchSpotify(q.trim())); // Spotify ids, for the playlist
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(null);
    }
  }

  async function add(t: SpotifyTrack) {
    setBusy(t.uri);
    setErr(null);
    try {
      await spotify.addTracks(playlist.id, [t.uri]);
      onAdded();
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3">
      <form onSubmit={search} className="flex gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search Spotify to add a track"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={busy === "search" || !q.trim()}
        >
          {busy === "search" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          Search
        </Button>
        {hits && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setHits(null)}
            title="Close results"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </form>
      {err && <p className="text-sm text-red-300">{err}</p>}
      {hits && hits.length === 0 && (
        <p className="text-sm text-muted-foreground">No matches.</p>
      )}
      {hits && hits.length > 0 && (
        <ul className="max-h-72 overflow-auto">
          {hits.map((t) => (
            <TrackRow
              key={t.uri}
              t={t}
              action={
                existing.has(t.uri) ? (
                  <span className="text-xs text-muted-foreground">Added</span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void add(t)}
                    disabled={busy === t.uri}
                  >
                    <Plus className="h-4 w-4" /> Add
                  </Button>
                )
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function PlaylistDetail({
  playlist,
  onRemoved,
  onChanged,
  onArtist,
  onHide,
}: {
  playlist: SpotifyPlaylist;
  onHide: (hidden: boolean) => void;
  onRemoved: () => void;
  onChanged: () => void;
  onArtist: (a: ArtistRef) => void;
}) {
  const [tracks, setTracksState] = useState<SpotifyTrack[] | null>(
    () => trackCache.get(playlist.id) ?? null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Keep the cache in step with edits made here.
  function setTracks(
    update: (cur: SpotifyTrack[] | null) => SpotifyTrack[] | null,
  ) {
    setTracksState((cur) => {
      const next = update(cur);
      if (next) trackCache.set(playlist.id, next);
      return next;
    });
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const editable = playlist.owned || playlist.collaborative;
  const wishes = useWishlist();

  async function load() {
    setErr(null);
    setRefreshing(true);
    try {
      const fresh = await fetchTracks(playlist.id);
      setTracksState(fresh);
    } catch (e) {
      setTracksState((cur) => cur ?? []);
      setErr(message(e));
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    setConfirming(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlist.id]);

  // Removing a track changes the playlist on Spotify, so it takes a second
  // click: the first turns the ✕ into a red "Remove" (resets after 4s).
  const [confirmUri, setConfirmUri] = useState<string | null>(null);
  useEffect(() => {
    if (!confirmUri) return;
    const t = window.setTimeout(() => setConfirmUri(null), 4000);
    return () => window.clearTimeout(t);
  }, [confirmUri]);

  async function removeTrack(t: SpotifyTrack) {
    setConfirmUri(null);
    setBusy(t.uri);
    setErr(null);
    try {
      await spotify.removeTracks(playlist.id, [t.uri]);
      setTracks((cur) => cur?.filter((x) => x.uri !== t.uri) ?? null);
      onChanged();
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(null);
    }
  }

  async function removePlaylist() {
    setBusy("playlist");
    setErr(null);
    try {
      await spotify.removePlaylist(playlist.id);
      onRemoved();
    } catch (e) {
      setErr(message(e));
      setBusy(null);
    }
  }

  const owned = tracks?.filter((t) => t.owned).length ?? 0;
  const uris = useMemo(() => new Set(tracks?.map((t) => t.uri)), [tracks]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-start gap-4 pb-4">
        <Cover src={playlist.image} className="h-20 w-20 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold tracking-tight">
            <PlaylistName name={playlist.name} />
          </h2>
          <p className="text-sm text-muted-foreground">
            {playlist.owned
              ? "Your playlist"
              : `By ${playlist.owner ?? "someone else"}`}{" "}
            · {tracks ? tracks.length : playlist.total} tracks
            {tracks && tracks.length > 0 && ` · ${owned} in your library`}
            {refreshing && tracks && (
              <Loader2 className="ml-2 inline h-3 w-3 animate-spin align-middle" />
            )}
          </p>
          <div className="mt-2 flex gap-2">
            {playlist.url && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  openInSpotify(`spotify:playlist:${playlist.id}`, playlist.url)
                }
              >
                <SpotifyIcon /> Open in Spotify
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onHide(!playlist.hidden)}
              title={
                playlist.hidden
                  ? "Show this playlist in the app's list again"
                  : "Hide this playlist from the app's list. Nothing changes on Spotify."
              }
            >
              {playlist.hidden ? (
                <>
                  <Eye className="h-4 w-4" /> Show in app
                </>
              ) : (
                <>
                  <EyeOff className="h-4 w-4" /> Hide from app
                </>
              )}
            </Button>
            {!confirming && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfirming(true)}
              >
                <Trash2 className="h-4 w-4" /> Remove playlist
              </Button>
            )}
          </div>
        </div>
      </header>

      {confirming && (
        <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm">
          <p className="text-red-200">
            Remove “{playlist.name || "Untitled playlist"}” from your Spotify
            library?
            {playlist.owned
              ? " Spotify doesn’t truly delete playlists: it disappears from your account, and Spotify support can restore it for a while."
              : " You’ll stop following it; the owner keeps it."}
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(false)}
              disabled={busy === "playlist"}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              className="bg-red-600 text-white hover:bg-red-600/90"
              onClick={() => void removePlaylist()}
              disabled={busy === "playlist"}
            >
              Remove
            </Button>
          </div>
        </div>
      )}

      {editable && (
        <AddTracks
          playlist={playlist}
          existing={uris}
          onAdded={() => {
            void load();
            onChanged();
          }}
        />
      )}
      {err && <p className="mt-3 text-sm text-red-300">{err}</p>}
      {wishes.error && (
        <p className="mt-3 text-sm text-red-300">{wishes.error}</p>
      )}

      <div className="mt-3 min-h-0 flex-1 overflow-auto">
        {tracks === null && <ListSkeleton rows={8} />}
        {tracks && tracks.length === 0 && !err && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            This playlist is empty.
          </p>
        )}
        {tracks && tracks.length > 0 && (
          <ul>
            {tracks.map((t, i) => (
              <TrackRow
                key={`${t.uri}-${i}`}
                t={t}
                onArtist={onArtist}
                action={
                  <>
                    {!t.owned && (
                      <WishButton
                        on={!!wishes.wishFor(t)}
                        onAdd={() =>
                          void wishes.add(t, {
                            playlist_id: playlist.id,
                            playlist_name: playlist.name,
                          })
                        }
                        onRemove={() => {
                          const w = wishes.wishFor(t);
                          if (w) void wishes.remove(w.uri);
                        }}
                      />
                    )}
                    {editable &&
                      (confirmUri === t.uri ? (
                        <span className="flex items-center gap-1">
                          <Button
                            size="sm"
                            className="bg-red-600 text-white hover:bg-red-600/90"
                            title="Remove this track from the playlist on Spotify"
                            onClick={() => void removeTrack(t)}
                          >
                            Remove
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Keep it"
                            aria-label="Cancel"
                            onClick={() => setConfirmUri(null)}
                          >
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          title="Remove from playlist"
                          onClick={() => setConfirmUri(t.uri)}
                          disabled={busy === t.uri}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      ))}
                  </>
                }
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Connect({
  waiting,
  error,
  problem,
  canSearch,
  onConnect,
  onCancel,
}: {
  waiting: boolean;
  error: string | null;
  problem: string | null;
  /** Search already works without connecting: say so. */
  canSearch?: boolean;
  onConnect: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
      <SpotifyIcon className="h-12 w-12" />
      <div>
        <h2 className="text-xl font-semibold">Connect Spotify</h2>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          See your playlists, which tracks you already have, and add or remove
          tracks. You sign in on Spotify’s site; the app never sees your
          password.
        </p>
        {canSearch && (
          <p className="mt-2 max-w-md text-sm text-muted-foreground">
            Searching and browsing artists works without connecting: use the
            search bar above.
          </p>
        )}
      </div>
      {waiting ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Waiting for you to
          approve in your browser…
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button onClick={onConnect}>
          <SpotifyIcon /> Connect Spotify
        </Button>
      )}
      {error && <p className="max-w-md text-sm text-red-300">{error}</p>}
      {problem && !waiting && <ReportProblem problem={problem} />}
    </div>
  );
}

// The last search survives switching sections and views.
let lastSearch: { q: string; results: SpotifyTrack[]; more: boolean } | null =
  null;

/** Spotify track search: query, paged results (10 per call, up to 100). */
function useTrackSearch() {
  const [q, setQ] = useState(lastSearch?.q ?? "");
  const [results, setResults] = useState<SpotifyTrack[] | null>(
    lastSearch?.results ?? null,
  );
  const [more, setMore] = useState(lastSearch?.more ?? false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const searched = useRef(lastSearch?.q ?? "");

  async function run(offset = 0, override?: string) {
    const query = override ?? (offset ? searched.current : q.trim());
    if (!query) return;
    setBusy(true);
    setErr(null);
    try {
      const page = await spotify.search(query, offset);
      const next = offset ? [...(results ?? []), ...page] : page;
      const hasMore = page.length === 10 && next.length < 100;
      searched.current = query;
      setResults(next);
      setMore(hasMore);
      lastSearch = { q: query, results: next, more: hasMore };
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(false);
    }
  }

  return { q, setQ, results, more, busy, err, run, searched: searched.current };
}

// ---- as-you-type preview ---------------------------------------------------------

// Prefetch an artist's page only when the pointer rests on them, not when it
// just passes over: every prefetch spends Spotify requests.
let hoverTimer: number | undefined;
function hoverArtist(id: string) {
  window.clearTimeout(hoverTimer);
  hoverTimer = window.setTimeout(() => prefetchArtist(id), 300);
}
function cancelHover() {
  window.clearTimeout(hoverTimer);
}

const PREVIEW_DEBOUNCE_MS = 250;
const previewCache = new Map<
  string,
  { artists: SpotifyArtist[]; tracks: SpotifyTrack[] }
>();

/** Top artists + tracks for what's typed, fetched after a short pause. Cached
    per query; answers to older keystrokes are dropped. */
function usePreview(q: string, enabled: boolean) {
  const [preview, setPreview] = useState<{
    artists: SpotifyArtist[];
    tracks: SpotifyTrack[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const latest = useRef("");

  useEffect(() => {
    const query = q.trim();
    latest.current = query;
    if (!enabled || query.length < 2) {
      setPreview(null);
      setLoading(false);
      return;
    }
    const cached = previewCache.get(query.toLowerCase());
    if (cached) {
      setPreview(cached);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const p = await spotify.preview(query);
        previewCache.set(query.toLowerCase(), p);
        if (latest.current === query) setPreview(p);
      } catch {
        /* the full search will report errors */
      } finally {
        if (latest.current === query) setLoading(false);
      }
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [q, enabled]);

  return { preview, loading };
}

function SearchPreview({
  preview,
  loading,
  onArtist,
  onShowAll,
}: {
  preview: { artists: SpotifyArtist[]; tracks: SpotifyTrack[] } | null;
  loading: boolean;
  onArtist: (a: SpotifyArtist | ArtistRef) => void;
  onShowAll: () => void;
}) {
  const wishes = useWishlist();
  const empty =
    preview && preview.artists.length === 0 && preview.tracks.length === 0;
  return (
    <div
      // Keep focus in the search box while clicking inside the preview.
      onMouseDown={(e) => e.preventDefault()}
      className="absolute left-0 right-0 top-full z-30 mt-2 max-h-[70vh] overflow-auto rounded-lg border border-border bg-card p-2 shadow-2xl"
    >
      {!preview && loading && (
        <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Searching…
        </div>
      )}
      {empty && (
        <p className="p-3 text-sm text-muted-foreground">No matches yet.</p>
      )}
      {preview && preview.artists.length > 0 && (
        <>
          <div className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Artists
          </div>
          {preview.artists.map((a) => (
            <button
              key={a.id}
              onClick={() => onArtist(a)}
              onMouseEnter={() => hoverArtist(a.id)}
              onMouseLeave={cancelHover}
              className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent/60"
            >
              {a.image ? (
                <img
                  src={a.image}
                  alt=""
                  className="h-9 w-9 shrink-0 rounded-full object-cover"
                />
              ) : (
                <div className="h-9 w-9 shrink-0 rounded-full bg-muted" />
              )}
              <span className="truncate text-sm">{a.name}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                Artist
              </span>
            </button>
          ))}
        </>
      )}
      {preview && preview.tracks.length > 0 && (
        <>
          <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Tracks
          </div>
          <ul>
            {preview.tracks.map((t) => (
              <TrackRow
                key={t.uri}
                t={t}
                onArtist={onArtist}
                action={
                  !t.owned && (
                    <WishButton
                      on={!!wishes.wishFor(t)}
                      onAdd={() => void wishes.add(t, { search: t.name })}
                      onRemove={() => {
                        const w = wishes.wishFor(t);
                        if (w) void wishes.remove(w.uri);
                      }}
                    />
                  )
                }
              />
            ))}
          </ul>
        </>
      )}
      {preview && !empty && (
        <button
          onClick={onShowAll}
          className="mt-1 w-full rounded-md px-2 py-2 text-left text-sm text-primary hover:bg-accent/60"
        >
          Show all results ↵
        </button>
      )}
    </div>
  );
}

type TrackSearch = ReturnType<typeof useTrackSearch>;

/** Results of the header search, with In library / + Wishlist on each track. */
function SearchResults({
  search,
  onArtist,
}: {
  search: TrackSearch;
  onArtist: (a: ArtistRef) => void;
}) {
  const wishes = useWishlist();
  const { results, more, busy, err } = search;
  return (
    <div className="min-h-0 flex-1 overflow-auto px-8 pb-6">
      {err && <p className="mb-3 text-sm text-red-300">{err}</p>}
      {wishes.error && (
        <p className="mb-3 text-sm text-red-300">{wishes.error}</p>
      )}
      {results === null && (
        <p className="pt-10 text-center text-sm text-muted-foreground">
          Search for a track above. Ones you don’t have yet can go straight on
          your wishlist.
        </p>
      )}
      {results?.length === 0 && (
        <p className="pt-10 text-center text-sm text-muted-foreground">
          No matches for “{search.searched}”.
        </p>
      )}
      {results && results.length > 0 && (
        <ul className="max-w-3xl">
          {results.map((t) => (
            <TrackRow
              key={t.uri}
              t={t}
              onArtist={onArtist}
              action={
                !t.owned && (
                  <WishButton
                    on={!!wishes.wishFor(t)}
                    onAdd={() =>
                      void wishes.add(t, { search: search.searched })
                    }
                    onRemove={() => {
                      const w = wishes.wishFor(t);
                      if (w) void wishes.remove(w.uri);
                    }}
                  />
                )
              }
            />
          ))}
        </ul>
      )}
      {more && (
        <div className="max-w-3xl pt-3 text-center">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void search.run(results?.length ?? 0)}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} More
            results
          </Button>
        </div>
      )}
    </div>
  );
}

let lastTab: "playlists" | "search" = "search";

type Page = {
  kind: "artist" | "album";
  id: string;
  /** Shown while the page loads (e.g. the artist's name and photo from search). */
  initial?: { name?: string; image?: string | null };
};
let lastPages: Page[] = [];

export function SpotifyView() {
  const sp = useSpotify();
  const [playlists, setPlaylistsState] = useState<SpotifyPlaylist[] | null>(
    playlistCache,
  );
  const setPlaylists = (
    update:
      | SpotifyPlaylist[]
      | null
      | ((cur: SpotifyPlaylist[] | null) => SpotifyPlaylist[] | null),
  ) =>
    setPlaylistsState((cur) => {
      const next = typeof update === "function" ? update(cur) : update;
      playlistCache = next;
      return next;
    });
  const [selected, setSelected] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  async function loadPlaylists() {
    setErr(null);
    try {
      const lists = await spotify.playlists();
      setPlaylists(lists);
      const shown = lists.filter((p) => !p.hidden);
      setSelected((cur) =>
        cur && lists.some((p) => p.id === cur) ? cur : (shown[0]?.id ?? null),
      );
      void prefetch(shown.slice(0, PREFETCH_FIRST).map((p) => p.id));
    } catch (e) {
      if (e instanceof SpotifyApiError && e.code === "not_connected")
        void sp.refresh();
      setErr(message(e));
    }
  }

  useEffect(() => {
    if (sp.connected) void loadPlaylists();
    else if (sp.status) {
      clearSpotifyCache();
      setPlaylists(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp.connected]);

  async function create(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    setErr(null);
    try {
      const p = await spotify.createPlaylist(name);
      setNewName("");
      setPlaylists((cur) => [p, ...(cur ?? [])]);
      setSelected(p.id);
    } catch (e) {
      setErr(message(e));
    } finally {
      setCreating(false);
    }
  }

  const current = playlists?.find((p) => p.id === selected) ?? null;
  const shownLists = playlists?.filter((p) => !p.hidden) ?? null;
  const hiddenLists = playlists?.filter((p) => p.hidden) ?? [];
  const [showHidden, setShowHidden] = useState(false);

  // Hiding is the app's own setting: Spotify is never touched.
  async function setHidden(p: SpotifyPlaylist, hidden: boolean) {
    const mark = (h: boolean) =>
      setPlaylists(
        (cur) =>
          cur?.map((x) => (x.id === p.id ? { ...x, hidden: h } : x)) ?? null,
      );
    mark(hidden);
    if (hidden && selected === p.id) {
      setSelected(shownLists?.find((x) => x.id !== p.id)?.id ?? null);
    }
    try {
      await api.setPlaylistHidden(p.id, hidden);
    } catch (e) {
      mark(!hidden);
      setErr(message(e));
    }
  }

  const playlistRow = (p: SpotifyPlaylist) => (
    <li key={p.id} className="group relative">
      <button
        onClick={() => setSelected(p.id)}
        onMouseEnter={() => void prefetch([p.id])}
        className={cn(
          "flex w-full items-center gap-3 rounded-md px-2 py-1.5 pr-9 text-left",
          p.id === selected ? "bg-accent" : "hover:bg-accent/50",
          p.hidden && "opacity-60",
        )}
      >
        <Cover src={p.image} className="h-9 w-9 shrink-0" />
        <div className="min-w-0">
          <div className="truncate text-sm">
            <PlaylistName name={p.name} />
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {p.total} tracks
            {!p.owned && p.owner ? ` · ${p.owner}` : ""}
          </div>
        </div>
      </button>
      <button
        onClick={() => void setHidden(p, !p.hidden)}
        title={p.hidden ? "Show in the app" : "Hide from the app"}
        aria-label={p.hidden ? "Show playlist" : "Hide playlist"}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
      >
        {p.hidden ? (
          <Eye className="h-4 w-4" />
        ) : (
          <EyeOff className="h-4 w-4" />
        )}
      </button>
    </li>
  );
  const [tab, setTabState] = useState(lastTab);
  const setTab = (t: typeof tab) => {
    lastTab = t;
    setTabState(t);
  };
  const search = useTrackSearch();
  const searchBox = useRef<HTMLInputElement>(null);
  // Search, artists and releases work without connecting (via the search
  // proxy); playlists need the user's own Spotify sign-in.
  // Lookups are Deezer's, so search always works. Playlists (Spotify) only with
  // the "spotify" feature flag (Settings → Experimental) and a sign-in.
  const { features } = useFeatures();
  const playlistsOn = !!features.spotify;
  const canSearch = true;
  const tabNow = playlistsOn ? tab : "search";
  // Artist / release pages, as a stack so Back returns to wherever you came from.
  const [pages, setPages] = useState<Page[]>(lastPages);
  const go = (next: Page[]) => {
    lastPages = next;
    setPages(next);
  };
  const openArtist = (a: {
    id: string;
    name?: string;
    image?: string | null;
  }) =>
    go([
      ...pages,
      { kind: "artist", id: a.id, initial: { name: a.name, image: a.image } },
    ]);
  const openRelease = (r: { id: string }) =>
    go([...pages, { kind: "album", id: r.id }]);
  const back = () => go(pages.slice(0, -1));
  const page = pages[pages.length - 1];
  const [previewOpen, setPreviewOpen] = useState(false);
  const { preview, loading: previewLoading } = usePreview(
    search.q,
    previewOpen,
  );

  function showAll(query?: string) {
    setPreviewOpen(false);
    go([]);
    setTab("search");
    void search.run(0, query);
  }

  // ⌘K / Ctrl+K, or "/" when not typing, jumps to the search bar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest(
        "input, textarea, select",
      );
      if (
        (e.key === "k" && (e.metaKey || e.ctrlKey)) ||
        (e.key === "/" && !typing)
      ) {
        e.preventDefault();
        searchBox.current?.focus();
        searchBox.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between px-8 pb-4 pt-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {playlistsOn ? "Spotify" : "Search"}
          </h1>
          {!playlistsOn && (
            <p className="text-sm text-muted-foreground">
              Tracks, artists and releases, from Deezer.
            </p>
          )}
          {playlistsOn && sp.user && (
            <p className="text-sm text-muted-foreground">
              Signed in as {sp.user.display_name}
            </p>
          )}
        </div>
        {sp.connected && tabNow === "playlists" && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadPlaylists()}
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
        )}
      </header>
      {canSearch && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            showAll();
          }}
          className="flex max-w-3xl gap-2 px-8 pb-4"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchBox}
              autoFocus={tab === "search"}
              value={search.q}
              onChange={(e) => {
                search.setQ(e.target.value);
                setPreviewOpen(true);
              }}
              onFocus={() =>
                search.q.trim().length >= 2 && setPreviewOpen(true)
              }
              onBlur={() => setPreviewOpen(false)}
              onKeyDown={(e) => e.key === "Escape" && setPreviewOpen(false)}
              placeholder="Search for a track, artist or remix"
              className="h-12 w-full rounded-lg border border-input bg-card pl-11 pr-16 text-base shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              ⌘K
            </kbd>
            {previewOpen && search.q.trim().length >= 2 && (
              <SearchPreview
                preview={preview}
                loading={previewLoading}
                onArtist={(a) => {
                  setPreviewOpen(false);
                  openArtist(a);
                }}
                onShowAll={() => showAll()}
              />
            )}
          </div>
          <Button
            type="submit"
            className="h-12 px-5"
            disabled={search.busy || !search.q.trim()}
          >
            {search.busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            Search
          </Button>
        </form>
      )}
      {playlistsOn && (
        <div className="px-8 pb-4">
          <div className="inline-flex rounded-md border border-border p-0.5">
            {(
              [
                ["search", "Search results"],
                ["playlists", "Your playlists"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => {
                  go([]);
                  setTab(id);
                }}
                className={cn(
                  "rounded px-3 py-1 text-sm",
                  tabNow === id
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {playlistsOn && sp.status === null ? (
        <div className="px-8">
          <ListSkeleton rows={6} />
        </div>
      ) : !canSearch || (!sp.connected && !page && tabNow === "playlists") ? (
        <Connect
          waiting={sp.waiting}
          error={sp.error}
          problem={sp.problem}
          canSearch={canSearch}
          onConnect={() => void sp.connect()}
          onCancel={sp.cancel}
        />
      ) : page?.kind === "artist" ? (
        <ArtistPage
          key={page.id}
          id={page.id}
          initial={page.initial}
          onArtist={openArtist}
          onBack={back}
          onRelease={openRelease}
        />
      ) : page?.kind === "album" ? (
        <AlbumPage
          key={page.id}
          id={page.id}
          onBack={back}
          onArtist={openArtist}
        />
      ) : tabNow === "search" ? (
        <SearchResults search={search} onArtist={openArtist} />
      ) : (
        <div className="flex min-h-0 flex-1 gap-6 px-8 pb-6">
          <aside className="flex w-72 shrink-0 flex-col">
            <form onSubmit={create} className="mb-3 flex gap-2">
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="New playlist name"
              />
              <Button
                type="submit"
                size="sm"
                disabled={creating || !newName.trim()}
                title="Create playlist"
              >
                {creating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
              </Button>
            </form>
            {err && <p className="mb-2 text-sm text-red-300">{err}</p>}
            <div className="min-h-0 flex-1 overflow-auto">
              {playlists === null && !err && <ListSkeleton rows={8} />}
              {shownLists && shownLists.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {hiddenLists.length
                    ? "All your playlists are hidden. Show one from Hidden below."
                    : "No playlists yet. Create one above."}
                </p>
              )}
              <ul className="space-y-0.5">{shownLists?.map(playlistRow)}</ul>
              {hiddenLists.length > 0 && (
                <div className="mt-3 border-t border-border/60 pt-2">
                  <button
                    onClick={() => setShowHidden((v) => !v)}
                    className="flex w-full items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <ChevronRight
                      className={cn(
                        "h-3.5 w-3.5 transition-transform",
                        showHidden && "rotate-90",
                      )}
                    />
                    Hidden ({hiddenLists.length})
                  </button>
                  {showHidden && (
                    <ul className="mt-1 space-y-0.5">
                      {hiddenLists.map(playlistRow)}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </aside>
          <section className="min-w-0 flex-1">
            {current ? (
              <PlaylistDetail
                key={current.id}
                playlist={current}
                onRemoved={() => {
                  setPlaylists(
                    (cur) => cur?.filter((p) => p.id !== current.id) ?? null,
                  );
                  setSelected(null);
                }}
                onChanged={() => void loadPlaylists()}
                onArtist={openArtist}
                onHide={(hidden) => void setHidden(current, hidden)}
              />
            ) : (
              <p className="pt-10 text-center text-sm text-muted-foreground">
                Pick a playlist to see its tracks.
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
