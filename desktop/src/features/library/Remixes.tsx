// "Find remixes": other versions of a library track (remixes, edits, dubs)
// from the catalogue (Deezer), each with + Wishlist. The original cut and the
// version the user has are left out; owned ones show In library.
import { Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { catalogueMessage as message } from "@/features/catalogue/api";
import { TrackRow, WishButton } from "@/features/search/TrackParts";
import { type CatalogueTrack, catalogue } from "@/features/catalogue/api";
import { useWishlist } from "@/features/wishlist/useWishlist";

export function RemixesDialog({
  artist,
  title,
  version,
  onClose,
}: {
  artist: string;
  title: string;
  version: string;
  onClose: () => void;
}) {
  const [tracks, setTracks] = useState<CatalogueTrack[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wishes = useWishlist();
  useEffect(() => {
    let live = true;
    catalogue
      .remixes(artist, title, version)
      .then((t) => live && setTracks(t))
      .catch((e) => live && setError(message(e)));
    return () => {
      live = false;
    };
  }, [artist, title, version]);

  return (
    <Dialog
      onClose={onClose}
      className="flex max-h-[80vh] max-w-2xl flex-col p-6"
    >
      <div className="mb-4 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">Remixes</h2>
          <p className="truncate text-sm text-muted-foreground">
            Other versions of {artist} – {title}, from Deezer
          </p>
        </div>
        <button
          onClick={onClose}
          title="Close"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {(error || wishes.error) && (
          <p className="mb-3 text-sm text-red-300">{error || wishes.error}</p>
        )}
        {!tracks && !error && (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Looking for remixes…
          </p>
        )}
        {tracks?.length === 0 && (
          <p className="py-10 text-center text-sm text-muted-foreground">
            No other versions found on Deezer.
          </p>
        )}
        {tracks && tracks.length > 0 && (
          <ul>
            {tracks.map((t) => (
              <TrackRow
                key={t.uri}
                t={t}
                action={
                  !t.owned && (
                    <WishButton
                      on={!!wishes.wishFor(t)}
                      onAdd={() =>
                        void wishes.add(t, {
                          search: `Remixes of ${artist} – ${title}`,
                        })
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
      </div>
    </Dialog>
  );
}
