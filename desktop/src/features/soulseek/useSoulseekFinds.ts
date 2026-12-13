import { useCallback, useEffect, useState } from "react";
import { type WishItem, wishlistApi } from "@/features/wishlist/api";
import { useFeatures } from "@/lib/useFeatures";

// Watched wishes the app's Soulseek check has found: each announced once
// (remembered across launches), until the user has the track.
const SEEN = "dj-soulseek-announced";

function seen(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? "{}");
  } catch {
    return {};
  }
}

export function useSoulseekFinds() {
  const { features } = useFeatures();
  const [fresh, setFresh] = useState<WishItem[]>([]);

  const check = useCallback(async () => {
    try {
      const items = await wishlistApi.all();
      const known = seen();
      const found = items.filter(
        (i) =>
          !i.got_at &&
          i.soulseek?.found_at &&
          known[i.uri] !== i.soulseek.found_at,
      );
      if (!found.length) return;
      for (const i of found) known[i.uri] = i.soulseek!.found_at!;
      localStorage.setItem(SEEN, JSON.stringify(known));
      setFresh(found);
    } catch {
      /* sidecar busy: next round */
    }
  }, []);

  // The check runs in the background every few minutes; look as often.
  useEffect(() => {
    if (!features.soulseek) return;
    void check();
    const t = window.setInterval(() => void check(), 120_000);
    return () => window.clearInterval(t);
  }, [features.soulseek, check]);

  const dismiss = useCallback(() => setFresh([]), []);
  return { fresh, dismiss };
}
