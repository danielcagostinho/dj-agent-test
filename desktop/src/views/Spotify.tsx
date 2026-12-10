import {
  Check,
  ListMusic,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { ReportProblem } from "@/components/ReportProblem";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/ui/skeleton";
import {
  type SpotifyPlaylist,
  type SpotifyTrack,
  SpotifyApiError,
  openInSpotify,
  spotify,
} from "@/lib/api";
import { useSpotify } from "@/lib/useSpotify";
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
      if (e instanceof SpotifyApiError && e.code === "rate_limited") {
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
    if (e.code === "rate_limited") return "Spotify is busy. Wait a moment and try again.";
    if (e.status === 403 || e.status === 404)
      return "Spotify only shares the tracks of playlists you own or collaborate on.";
    return e.message;
  }
  return String(e);
}

function Cover({ src, className }: { src: string | null; className?: string }) {
  return src ? (
    <img src={src} alt="" loading="lazy" className={cn("rounded object-cover", className)} />
  ) : (
    <div className={cn("flex items-center justify-center rounded bg-muted", className)}>
      <ListMusic className="h-4 w-4 text-muted-foreground" />
    </div>
  );
}

/** Spotify allows blank playlist names; show something rather than an empty row. */
function PlaylistName({ name }: { name: string | null }) {
  return name ? (
    <>{name}</>
  ) : (
    <span className="italic text-muted-foreground">Untitled playlist</span>
  );
}

function OwnedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">
      <Check className="h-3 w-3" /> In library
    </span>
  );
}

function TrackRow({
  t,
  action,
}: {
  t: SpotifyTrack;
  action?: React.ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent/50">
      <Cover src={t.image} className="h-10 w-10 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-foreground">
          {t.title}
          {t.version && <span className="text-muted-foreground"> ({t.version})</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground">{t.artist}</div>
      </div>
      {t.owned && <OwnedBadge />}
      {action}
    </li>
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
      setHits(await spotify.search(q.trim()));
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
        <Button type="submit" variant="outline" disabled={busy === "search" || !q.trim()}>
          {busy === "search" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          Search
        </Button>
        {hits && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setHits(null)} title="Close results">
            <X className="h-4 w-4" />
          </Button>
        )}
      </form>
      {err && <p className="text-sm text-red-300">{err}</p>}
      {hits && hits.length === 0 && <p className="text-sm text-muted-foreground">No matches.</p>}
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
                  <Button size="sm" variant="outline" onClick={() => void add(t)} disabled={busy === t.uri}>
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
}: {
  playlist: SpotifyPlaylist;
  onRemoved: () => void;
  onChanged: () => void;
}) {
  const [tracks, setTracksState] = useState<SpotifyTrack[] | null>(
    () => trackCache.get(playlist.id) ?? null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Keep the cache in step with edits made here.
  function setTracks(update: (cur: SpotifyTrack[] | null) => SpotifyTrack[] | null) {
    setTracksState((cur) => {
      const next = update(cur);
      if (next) trackCache.set(playlist.id, next);
      return next;
    });
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const editable = playlist.owned || playlist.collaborative;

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

  async function removeTrack(t: SpotifyTrack) {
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
            {playlist.owned ? "Your playlist" : `By ${playlist.owner ?? "someone else"}`} ·{" "}
            {tracks ? tracks.length : playlist.total} tracks
            {tracks && tracks.length > 0 && ` · ${owned} in your library`}
            {refreshing && tracks && (
              <Loader2 className="ml-2 inline h-3 w-3 animate-spin align-middle" />
            )}
          </p>
          <div className="mt-2 flex gap-2">
            {playlist.url && (
              <Button size="sm" variant="ghost" onClick={() => openInSpotify(`spotify:playlist:${playlist.id}`, playlist.url)}>
                <SpotifyIcon /> Open in Spotify
              </Button>
            )}
            {!confirming && (
              <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                <Trash2 className="h-4 w-4" /> Remove playlist
              </Button>
            )}
          </div>
        </div>
      </header>

      {confirming && (
        <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm">
          <p className="text-red-200">
            Remove “{playlist.name || "Untitled playlist"}” from your Spotify library?
            {playlist.owned
              ? " Spotify doesn’t truly delete playlists: it disappears from your account, and Spotify support can restore it for a while."
              : " You’ll stop following it; the owner keeps it."}
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy === "playlist"}>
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

      {editable && <AddTracks playlist={playlist} existing={uris} onAdded={() => { void load(); onChanged(); }} />}
      {err && <p className="mt-3 text-sm text-red-300">{err}</p>}

      <div className="mt-3 min-h-0 flex-1 overflow-auto">
        {tracks === null && <ListSkeleton rows={8} />}
        {tracks && tracks.length === 0 && !err && (
          <p className="py-8 text-center text-sm text-muted-foreground">This playlist is empty.</p>
        )}
        {tracks && tracks.length > 0 && (
          <ul>
            {tracks.map((t, i) => (
              <TrackRow
                key={`${t.uri}-${i}`}
                t={t}
                action={
                  editable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Remove from playlist"
                      onClick={() => void removeTrack(t)}
                      disabled={busy === t.uri}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  )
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
  onConnect,
  onCancel,
}: {
  waiting: boolean;
  error: string | null;
  problem: string | null;
  onConnect: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
      <SpotifyIcon className="h-12 w-12" />
      <div>
        <h2 className="text-xl font-semibold">Connect Spotify</h2>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          See your playlists, which tracks you already have, and add or remove tracks. You sign
          in on Spotify’s site; the app never sees your password.
        </p>
      </div>
      {waiting ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Waiting for you to approve in your
          browser…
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

export function SpotifyView() {
  const sp = useSpotify();
  const [playlists, setPlaylistsState] = useState<SpotifyPlaylist[] | null>(playlistCache);
  const setPlaylists = (
    update: SpotifyPlaylist[] | null | ((cur: SpotifyPlaylist[] | null) => SpotifyPlaylist[] | null),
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
      setSelected((cur) => (cur && lists.some((p) => p.id === cur) ? cur : (lists[0]?.id ?? null)));
      void prefetch(lists.slice(0, PREFETCH_FIRST).map((p) => p.id));
    } catch (e) {
      if (e instanceof SpotifyApiError && e.code === "not_connected") void sp.refresh();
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

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between px-8 pb-4 pt-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Spotify</h1>
          {sp.user && (
            <p className="text-sm text-muted-foreground">Signed in as {sp.user.display_name}</p>
          )}
        </div>
        {sp.connected && (
          <Button variant="outline" size="sm" onClick={() => void loadPlaylists()}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
        )}
      </header>

      {sp.status === null ? (
        <div className="px-8">
          <ListSkeleton rows={6} />
        </div>
      ) : !sp.connected ? (
        <Connect
          waiting={sp.waiting}
          error={sp.error}
          problem={sp.problem}
          onConnect={() => void sp.connect()}
          onCancel={sp.cancel}
        />
      ) : (
        <div className="flex min-h-0 flex-1 gap-6 px-8 pb-6">
          <aside className="flex w-72 shrink-0 flex-col">
            <form onSubmit={create} className="mb-3 flex gap-2">
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="New playlist name"
              />
              <Button type="submit" size="sm" disabled={creating || !newName.trim()} title="Create playlist">
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              </Button>
            </form>
            {err && <p className="mb-2 text-sm text-red-300">{err}</p>}
            <div className="min-h-0 flex-1 overflow-auto">
              {playlists === null && !err && <ListSkeleton rows={8} />}
              {playlists && playlists.length === 0 && (
                <p className="text-sm text-muted-foreground">No playlists yet. Create one above.</p>
              )}
              <ul className="space-y-0.5">
                {playlists?.map((p) => (
                  <li key={p.id}>
                    <button
                      onClick={() => setSelected(p.id)}
                      onMouseEnter={() => void prefetch([p.id])}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left",
                        p.id === selected ? "bg-accent" : "hover:bg-accent/50",
                      )}
                    >
                      <Cover src={p.image} className="h-9 w-9 shrink-0" />
                      <div className="min-w-0">
                        <div className="truncate text-sm">
                          <PlaylistName name={p.name} />
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {p.total} tracks{!p.owned && p.owner ? ` · ${p.owner}` : ""}
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
          <section className="min-w-0 flex-1">
            {current ? (
              <PlaylistDetail
                key={current.id}
                playlist={current}
                onRemoved={() => {
                  setPlaylists((cur) => cur?.filter((p) => p.id !== current.id) ?? null);
                  setSelected(null);
                }}
                onChanged={() => void loadPlaylists()}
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
