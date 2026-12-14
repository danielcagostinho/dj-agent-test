import { Heart, X } from "lucide-react";
import { useEffect, useState } from "react";
import { usePlayer } from "@/features/player/PlayerProvider";
import { useSetPlayer } from "@/features/sets/SetPlayer";
import type { WishItem } from "@/features/wishlist/api";
import { cn } from "@/lib/utils";

const FOLDER = { staging: "Staging", library: "your Library" } as const;

/** "A track on your wishlist arrived": click to review it. Hides itself after
 *  a while unless the pointer is on it; the sidebar badge stays until reviewed. */
export function ArrivalToast({
  items,
  onReview,
  onDismiss,
}: {
  items: WishItem[];
  onReview: () => void;
  onDismiss: () => void;
}) {
  const [hover, setHover] = useState(false);
  // Sit above the player bars (library track, saved set) when they're open.
  const { current } = usePlayer();
  const bars = (current ? 1 : 0) + (useSetPlayer().barShown ? 1 : 0);
  useEffect(() => {
    if (!items.length || hover) return;
    const t = window.setTimeout(onDismiss, 15_000);
    return () => window.clearTimeout(t);
  }, [items, hover, onDismiss]);

  if (!items.length) return null;
  const one = items.length === 1 ? items[0] : null;

  return (
    <div
      role="status"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className={cn(
        "fixed right-6 z-toast w-80 animate-fade-in rounded-lg border border-border bg-card shadow-xl shadow-black/40",
        ["bottom-6", "bottom-28", "bottom-[11rem]"][bars],
      )}
    >
      <button
        onClick={onReview}
        className="flex w-full items-start gap-3 rounded-lg p-3 pr-9 text-left hover:bg-accent/40"
      >
        {one?.image ? (
          <img
            src={one.image}
            alt=""
            className="h-11 w-11 shrink-0 rounded object-cover"
          />
        ) : (
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded bg-sky-500/15">
            <Heart className="h-5 w-5 fill-sky-400 text-sky-400" />
          </div>
        )}
        <div className="min-w-0">
          <div className="text-xs font-medium text-sky-300">
            From your wishlist
          </div>
          <div className="truncate text-sm font-medium">
            {one
              ? `${one.title}${one.version ? ` (${one.version})` : ""}`
              : `${items.length} tracks arrived`}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {one
              ? `${one.artist} · now in ${FOLDER[one.arrival!.folder]}`
              : "Now in Staging or your Library"}
          </div>
          <div className="mt-1.5 text-xs font-medium text-primary">
            Check it’s the right track →
          </div>
        </div>
      </button>
      <button
        onClick={onDismiss}
        aria-label="Dismiss"
        title="Dismiss"
        className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
