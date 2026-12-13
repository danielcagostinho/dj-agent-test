// Searching the catalogue: the typed-ahead preview (artists and tracks) and
// the full results list.
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ArtistRef, type SpotifyArtist, type SpotifyTrack, spotify } from "@/features/spotify/api";
import { TrackRow, WishButton } from "@/features/search/SpotifyParts";
import { prefetchArtist } from "@/features/search/Artist";
import { useWishlist } from "@/features/wishlist/useWishlist";
import { message } from "@/features/search/Playlists";

// The last search survives switching sections and views.
let lastSearch: { q: string; results: SpotifyTrack[]; more: boolean } | null =
  null;

/** Spotify track search: query, paged results (10 per call, up to 100). */
export function useTrackSearch() {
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
export function usePreview(q: string, enabled: boolean) {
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

export function SearchPreview({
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
export function SearchResults({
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
