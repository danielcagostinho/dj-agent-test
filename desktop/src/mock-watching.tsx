// THROWAWAY (for review, not committed): the Watching report and the "Found on
// Soulseek" toast with sample data. Open http://localhost:5173/mock-watching.html
// (?view=toast for the toast). Remove with this file, mock-watching.html, and
// the `export` on WatchingReport in views/Wishlist.tsx.
import { createRoot } from "react-dom/client";
import "./index.css";
import { SoulseekFoundToast } from "@/features/soulseek/Soulseek";
import type { WishItem } from "@/features/wishlist/api";
import { WatchingReport } from "@/features/wishlist/WatchingReport";
import type { Transfer } from "@/features/soulseek/api";
import { TransfersContext } from "@/features/soulseek/transfers";

const now = Date.now() / 1000;
const h = 3600;
const wish = (artist: string, title: string, version: string, soulseek: WishItem["soulseek"]) =>
  ({ uri: `deezer:track:${title}`, artist, title, version, added_at: now - 4 * 24 * h, source: {}, soulseek }) as unknown as WishItem;

const items: WishItem[] = [
  wish("Dabin, Syd Taylor", "Deepest Water", "Vincent Remix", {
    watched: true, checked_at: now - 3 * 60, found_at: now - 3 * 60, count: 3, best: "FLAC",
  }),
  wish("Knock2", "crank the bass, play the muzik", "SLICK & Lucky Remix", {
    watched: true, checked_at: now - 26 * h, found_at: now - 2 * 24 * h, count: 0, best: "MP3 320",
  }),
  wish("Odd Mob", "LEFT TO RIGHT", "Extended Mix", {
    watched: true, checked_at: now - 20 * h, found_at: now - 3 * 24 * h, count: 5, best: "FLAC",
  }),
  wish("Said the Sky", "All Falls Down", "", { watched: true, checked_at: now - 5 * h, count: 0 }),
  wish("Nurko, Donovan Woods", "When This is Over", "", { watched: true, checked_at: now - 9 * h, count: 0 }),
  wish("ISOKNOCK", "4EVR", "VIP", { watched: true }),
];

// The Odd Mob wish is downloading (shown from the shared download list).
const transfers = {
  items: [
    {
      id: "t1", username: "peer", filename: "Music\\Odd Mob - LEFT TO RIGHT (Extended Mix).flac",
      name: "Odd Mob - LEFT TO RIGHT (Extended Mix).flac", size: 1, artist: "Odd Mob",
      title: "LEFT TO RIGHT", version: "Extended Mix", uri: "deezer:track:LEFT TO RIGHT",
      set_id: null, started_at: now - 60, state: "downloading", percent: 62,
    } as Transfer,
  ],
  active: 1,
  waiting: 0,
  reload: async () => {},
};

const view = new URLSearchParams(location.search).get("view");
createRoot(document.getElementById("root")!).render(
  <TransfersContext.Provider value={transfers}>
  <div className="h-screen bg-background p-10 text-foreground">
    <h1 className="text-2xl font-semibold tracking-tight">Wishlist</h1>
    <p className="text-sm text-muted-foreground">Tracks you want and don’t have yet. 258 so far.</p>
    {view === "toast" ? (
      <SoulseekFoundToast items={[items[0]]} onOpen={() => {}} onDismiss={() => {}} />
    ) : (
      <WatchingReport items={items} onSearch={() => {}} onStop={() => {}} onClose={() => {}} />
    )}
  </div>
  </TransfersContext.Provider>,
);
