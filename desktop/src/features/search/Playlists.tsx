// The user's Spotify playlists: a session cache fetched ahead gently, the
// playlist page (tracks, owned marks, add to wishlist) and the Connect
// prompt.
import { Eye, EyeOff, Loader2, Plus, Search, Trash2, X } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { ReportProblem } from "@/features/feedback/ReportProblem";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type ArtistRef, type SpotifyPlaylist, type SpotifyTrack, SpotifyApiError, openInSpotify, spotify, spotifyLimitText } from "@/features/spotify/api";
import { Cover, TrackRow, WishButton } from "@/features/search/SpotifyParts";
import { useWishlist } from "@/features/wishlist/useWishlist";

// ---- cache + prefetch --------------------------------------------------------
// Playlist tracks are cached for the session so opening a playlist is instant;
// a cached one is shown at once and quietly refreshed. A few playlists, and any
// hovered one, are fetched ahead of time, gently: Spotify's rate limit is shared
// across the developer's whole account.

export const PREFETCH_FIRST = 6;
const PREFETCH_GAP_MS = 300;

const trackCache = new Map<string, SpotifyTrack[]>();
const inflight = new Map<string, Promise<SpotifyTrack[]>>();
/** The playlists last loaded, shown at once when the page comes back. */
export const playlistStore: { cached: SpotifyPlaylist[] | null } = {
  cached: null,
};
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

export async function prefetch(ids: string[]) {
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

export function clearSpotifyCache() {
  trackCache.clear();
  inflight.clear();
  playlistStore.cached = null;
}

export function message(e: unknown): string {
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
export function PlaylistName({ name }: { name: string | null }) {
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

export function PlaylistDetail({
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

export function Connect({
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
