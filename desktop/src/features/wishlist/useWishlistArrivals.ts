import { useCallback, useEffect, useRef, useState } from "react";
import { type WishItem, awaitingReview, wishlistApi } from "@/features/wishlist/api";
import { useFolderChanges } from "@/lib/useFolderChanges";

/**
 * Watches for wished-for tracks turning up in staging or the library. Checks
 * at launch and whenever either folder changes; `fresh` holds the arrivals not
 * yet announced this session (for the notification), `waiting` every arrival
 * still to be reviewed (for the sidebar badge).
 */
export function useWishlistArrivals() {
  const [waiting, setWaiting] = useState<WishItem[]>([]);
  const [fresh, setFresh] = useState<WishItem[]>([]);
  const announced = useRef(new Set<string>());

  const check = useCallback(async () => {
    try {
      const items = (await wishlistApi.all()).filter(awaitingReview);
      setWaiting(items);
      const unseen = items.filter((i) => !announced.current.has(i.uri));
      for (const i of unseen) announced.current.add(i.uri);
      if (unseen.length) setFresh(unseen);
      // Reviewed or gone elsewhere: drop it from the notification too.
      setFresh((cur) => cur.filter((c) => items.some((i) => i.uri === c.uri)));
    } catch {
      // The sidecar may still be starting; the next folder change retries.
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);
  useFolderChanges("staging", () => void check());
  useFolderChanges("library", () => void check());

  const dismiss = useCallback(() => setFresh([]), []);
  return { waiting, fresh, dismiss, check };
}
