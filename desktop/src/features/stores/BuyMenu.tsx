// "Buy": a track on Beatport (its search) or the iTunes Store (the track's
// page when Apple finds it, opened in the Music app's store; else a search).
// Each opens in the browser or the Music app; nothing is bought here.
import { ShoppingCart } from "lucide-react";
import { Menu } from "@/components/ui/menu";
import { getJSON } from "@/lib/http";
import {
  type StoreTrack,
  appleSearchUrl,
  beatportUrl,
  storeCountry,
} from "@/features/stores/links";

function open(url: string) {
  window.open(url, "_blank", "noopener");
}

async function buyOnItunes(t: StoreTrack) {
  const country = storeCountry(navigator.language);
  const q = new URLSearchParams({
    artist: t.artist,
    title: t.title,
    version: t.version ?? "",
    country,
  });
  try {
    const hit = await getJSON<{ found: boolean; url: string }>(
      `/api/stores/itunes?${q}`,
      1,
    );
    open(hit.url);
  } catch {
    open(appleSearchUrl(t, country));
  }
}

export function BuyMenu({
  track,
  triggerClassName,
}: {
  track: StoreTrack;
  triggerClassName?: string;
}) {
  return (
    <Menu
      label="Buy"
      trigger={<ShoppingCart className="h-4 w-4" />}
      triggerClassName={triggerClassName}
      items={[
        {
          label: "Buy on Beatport",
          title: "Search Beatport for this track, in your browser",
          onSelect: () => open(beatportUrl(track)),
        },
        {
          label: "Buy on iTunes",
          title: "Open this track in the iTunes Store",
          onSelect: () => void buyOnItunes(track),
        },
      ]}
    />
  );
}
