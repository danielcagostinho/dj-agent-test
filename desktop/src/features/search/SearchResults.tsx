// Searching the catalogue: the typed-ahead preview (artists and tracks) and
// the full results list.
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  type ArtistRef,
  type CatalogueArtist,
  type CatalogueTrack,
} from "@/features/catalogue/api";
import { TrackRow, WishButton } from "@/features/search/TrackParts";
import { prefetchArtist } from "@/features/search/Artist";
import { useWishlist } from "@/features/wishlist/useWishlist";
import type { useTrackSearch } from "@/features/search/useTrackSearch";

// ---- as-you-type preview ---------------------------------------------------------

// Prefetch an artist's page only when the pointer rests on them, not when it
// just passes over: every prefetch spends catalogue requests.
let hoverTimer: number | undefined;
function hoverArtist(id: string) {
  window.clearTimeout(hoverTimer);
  hoverTimer = window.setTimeout(() => prefetchArtist(id), 300);
}
function cancelHover() {
  window.clearTimeout(hoverTimer);
}

export function SearchPreview({
  preview,
  loading,
  onArtist,
  onShowAll,
}: {
  preview: { artists: CatalogueArtist[]; tracks: CatalogueTrack[] } | null;
  loading: boolean;
  onArtist: (a: CatalogueArtist | ArtistRef) => void;
  onShowAll: () => void;
}) {
  const wishes = useWishlist();
  const empty =
    preview && preview.artists.length === 0 && preview.tracks.length === 0;
  return (
    <div
      // Keep focus in the search box while clicking inside the preview.
      onMouseDown={(e) => e.preventDefault()}
      className="absolute left-0 right-0 top-full z-popover mt-2 max-h-[70vh] overflow-auto rounded-lg border border-border bg-card p-2 shadow-2xl"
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
