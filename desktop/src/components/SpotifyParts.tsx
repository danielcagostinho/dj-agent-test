import { useState } from "react";
import { Check, Heart, ListMusic, Plus } from "lucide-react";
import { Fragment } from "react";
import type { ArtistRef, SpotifyTrack } from "@/lib/api";
import { cn } from "@/lib/utils";

// Pieces shared by the Spotify tab, the search preview and artist/release pages.

export function Cover({
  src,
  className,
}: {
  src: string | null;
  className?: string;
}) {
  // A cover that won't load (e.g. Deezer's image server refusing) falls back
  // to the placeholder rather than a broken image.
  const [failed, setFailed] = useState<string | null>(null);
  return src && failed !== src ? (
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(src)}
      className={cn("rounded object-cover", className)}
    />
  ) : (
    <div
      className={cn(
        "flex items-center justify-center rounded bg-muted",
        className,
      )}
    >
      <ListMusic className="h-4 w-4 text-muted-foreground" />
    </div>
  );
}

/** A track's artists; each one a link to their page when `onArtist` is given. */
export function ArtistLinks({
  track,
  onArtist,
}: {
  track: Pick<SpotifyTrack, "artist" | "artist_refs">;
  onArtist?: (a: ArtistRef) => void;
}) {
  const refs = track.artist_refs ?? [];
  if (!onArtist || refs.length === 0) return <>{track.artist}</>;
  return (
    <>
      {refs.map((a, i) => (
        <Fragment key={a.id}>
          {i > 0 && ", "}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onArtist(a);
            }}
            className="hover:text-foreground hover:underline"
          >
            {a.name}
          </button>
        </Fragment>
      ))}
    </>
  );
}

/** Add a track to the wishlist, or take it off again. */
export function WishButton({
  on,
  onAdd,
  onRemove,
}: {
  on: boolean;
  onAdd: () => void;
  onRemove: () => void;
}) {
  return on ? (
    <button
      onClick={onRemove}
      title="On your wishlist. Click to remove."
      className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs text-primary hover:bg-primary/25"
    >
      <Heart className="h-3 w-3 fill-current" /> On wishlist
    </button>
  ) : (
    <button
      onClick={onAdd}
      title="Add to your wishlist"
      className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground"
    >
      <Plus className="h-3 w-3" /> Wishlist
    </button>
  );
}

export function OwnedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">
      <Check className="h-3 w-3" /> In library
    </span>
  );
}

export function TrackRow({
  t,
  action,
  onArtist,
  hideArt,
}: {
  t: SpotifyTrack;
  /** Leave out the cover (e.g. on a release page, where every track shares it). */
  hideArt?: boolean;
  action?: React.ReactNode;
  /** Makes each credited artist a link to their page. */
  onArtist?: (a: ArtistRef) => void;
}) {
  return (
    <li className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent/50">
      {!hideArt && <Cover src={t.image} className="h-10 w-10 shrink-0" />}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-foreground">
          {t.title}
          {t.version && (
            <span className="text-muted-foreground"> ({t.version})</span>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          <ArtistLinks track={t} onArtist={onArtist} />
        </div>
      </div>
      {t.owned && <OwnedBadge />}
      {action}
    </li>
  );
}
