import { useFeatures } from "@/lib/useFeatures";
import { ChevronRight, Eye, EyeOff, Loader2, Plus, RefreshCw, Search } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type SpotifyPlaylist, SpotifyApiError, spotify } from "@/features/spotify/api";
import { api } from "@/lib/api";
import { Cover } from "@/features/search/SpotifyParts";
import { AlbumPage, ArtistPage } from "@/features/search/Artist";
import { useSpotify } from "@/features/spotify/useSpotify";
import { cn } from "@/lib/utils";
import { playlistStore, PREFETCH_FIRST, prefetch, clearSpotifyCache, message, PlaylistName, PlaylistDetail, Connect } from "@/features/search/Playlists";
import { SearchPreview, SearchResults } from "@/features/search/SearchResults";
import { usePreview, useTrackSearch } from "@/features/search/useTrackSearch";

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
    playlistStore.cached,
  );
  const setPlaylists = (
    update:
      | SpotifyPlaylist[]
      | null
      | ((cur: SpotifyPlaylist[] | null) => SpotifyPlaylist[] | null),
  ) =>
    setPlaylistsState((cur) => {
      const next = typeof update === "function" ? update(cur) : update;
      playlistStore.cached = next;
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
