import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { type WishLookup, wishlistApi } from "@/features/wishlist/api";

/** "Find on Deezer": looks the wishes added as written (tracklist lines not
 *  found before) up again, for their covers and links. */
export function WishlistLookup({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<WishLookup | null>(null);

  useEffect(() => {
    void wishlistApi.lookupState().then(setState, () => undefined);
  }, []);

  useEffect(() => {
    if (!state?.running) return;
    const t = window.setInterval(async () => {
      const next = await wishlistApi.lookupState().catch(() => null);
      if (!next) return;
      setState(next);
      if (!next.running) onDone();
    }, 1500);
    return () => window.clearInterval(t);
  }, [state?.running, onDone]);

  if (!state) return null;
  if (state.running)
    return (
      <Button variant="outline" size="sm" disabled>
        <RefreshCw className="h-4 w-4 animate-spin" /> Looking up on Deezer…
      </Button>
    );
  const r = state.result;
  return (
    <>
      {(r || state.error) && (
        <span className="self-center text-xs text-muted-foreground">
          {state.error
            ? `Deezer lookup stopped: ${state.error}`
            : `Found ${r!.identified} on Deezer` +
              (r!.covers ? `, covers for ${r!.covers} more` : "") +
              "."}
        </span>
      )}
      {(state.waiting ?? 0) > 0 && (
        <Button
          variant="outline"
          size="sm"
          title={`Look for the ${state.waiting} tracks not found yet on Deezer, for their covers and links`}
          onClick={() =>
            void wishlistApi.lookup().then(setState, () => undefined)
          }
        >
          <RefreshCw className="h-4 w-4" /> Find on Deezer ({state.waiting})
        </Button>
      )}
    </>
  );
}
