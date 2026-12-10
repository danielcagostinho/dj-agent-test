import { Heart, X } from "lucide-react";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { ListSkeleton } from "@/components/ui/skeleton";
import { openInSpotify } from "@/lib/api";
import { useWishlist } from "@/lib/useWishlist";

function addedOn(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Tracks the user wants and doesn't have yet. */
export function WishlistView() {
  const w = useWishlist();

  return (
    <div className="flex h-full flex-col">
      <header className="px-8 pb-4 pt-8">
        <h1 className="text-2xl font-semibold tracking-tight">Wishlist</h1>
        <p className="text-sm text-muted-foreground">
          Tracks you want and don’t have yet.
          {w.items && w.items.length > 0 && ` ${w.items.length} so far.`}
        </p>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-8 pb-8">
        {w.error && <p className="mb-3 text-sm text-red-300">{w.error}</p>}
        {w.items === null && !w.error && <ListSkeleton rows={6} />}
        {w.items?.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <Heart className="h-8 w-8" />
            <div>Nothing here yet.</div>
            <div className="text-sm">
              In the Spotify tab, use <b>+ Wishlist</b> on tracks you don’t
              have, in a playlist or in Search.
            </div>
          </div>
        )}
        <ul className="space-y-1">
          {w.items?.map((i) => (
            <li
              key={i.uri}
              className="group flex items-center gap-3 rounded-md px-2 py-2 hover:bg-accent/50"
            >
              {i.image ? (
                <img
                  src={i.image}
                  alt=""
                  className="h-10 w-10 shrink-0 rounded object-cover"
                />
              ) : (
                <div className="h-10 w-10 shrink-0 rounded bg-muted" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">
                  {i.title}
                  {i.version && (
                    <span className="text-muted-foreground">
                      {" "}
                      ({i.version})
                    </span>
                  )}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {i.artist}
                </div>
              </div>
              <div className="hidden shrink-0 text-right text-xs text-muted-foreground sm:block">
                {i.source.playlist_name !== undefined && (
                  <div className="max-w-[14rem] truncate">
                    from {i.source.playlist_name || "Untitled playlist"}
                  </div>
                )}
                {i.source.release_name && (
                  <div className="max-w-[14rem] truncate">
                    from {i.source.release_name}
                  </div>
                )}
                {i.source.search && (
                  <div className="max-w-[14rem] truncate">
                    from search: “{i.source.search}”
                  </div>
                )}
                <div>{addedOn(i.added_at)}</div>
              </div>
              <button
                onClick={() => openInSpotify(i.uri, i.url)}
                title="Open in Spotify"
                className="shrink-0 rounded p-1.5 hover:bg-accent"
              >
                <SpotifyIcon />
              </button>
              <button
                onClick={() => void w.remove(i.uri)}
                title="Remove from wishlist"
                className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
