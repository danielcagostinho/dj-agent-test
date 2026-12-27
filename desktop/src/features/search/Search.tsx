import { Loader2, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AlbumPage, ArtistPage } from "@/features/search/Artist";
import { SearchPreview, SearchResults } from "@/features/search/SearchResults";
import { usePreview, useTrackSearch } from "@/features/search/useTrackSearch";

type Page = {
  kind: "artist" | "album";
  id: string;
  /** Shown while the page loads (e.g. the artist's name and photo from search). */
  initial?: { name?: string; image?: string | null };
};
let lastPages: Page[] = [];

/** Search (Deezer): tracks, artists and releases. */
export function SearchView() {
  const search = useTrackSearch();
  const searchBox = useRef<HTMLInputElement>(null);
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
      <header className="px-8 pb-4 pt-8">
        <h1 className="text-2xl font-semibold tracking-tight">Search</h1>
        <p className="text-sm text-muted-foreground">
          Tracks, artists and releases, from Deezer.
        </p>
      </header>
      {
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
              autoFocus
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
      }
      {page?.kind === "artist" ? (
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
      ) : (
        <SearchResults search={search} onArtist={openArtist} />
      )}
    </div>
  );
}
