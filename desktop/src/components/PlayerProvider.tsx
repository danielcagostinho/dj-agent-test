import { type ReactNode, createContext, useContext, useRef, useState } from "react";
import { AudioPlayer, type PlayerHandle } from "@/components/AudioPlayer";
import type { LibraryRow } from "@/lib/api";

interface PlayerApi {
  current: LibraryRow | null;
  isPlaying: boolean;
  /** Play a track. Pass the surrounding list as a queue to enable prev/next. */
  play: (row: LibraryRow, queue?: LibraryRow[]) => void;
  toggle: () => void;
}

const PlayerContext = createContext<PlayerApi | null>(null);

// eslint-disable-next-line react-refresh/only-export-components
export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer must be used within a PlayerProvider");
  return ctx;
}

/**
 * Owns audio playback for the whole app so the player bar persists across tab
 * switches. The bar renders at the bottom, below whatever view is active.
 */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<LibraryRow | null>(null);
  const [queue, setQueue] = useState<LibraryRow[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(1);
  const playerRef = useRef<PlayerHandle>(null);
  // Only the player mount that follows a real user selection should auto-play —
  // a bare remount (dev hot-reload / restore) must stay silent.
  const autoplay = useRef(false);

  function play(row: LibraryRow, q?: LibraryRow[]) {
    if (q) setQueue(q);
    autoplay.current = true;
    setCurrent(row);
  }

  const idx = current ? queue.findIndex((r) => r.path === current.path) : -1;

  return (
    <PlayerContext.Provider
      value={{ current, isPlaying, play, toggle: () => playerRef.current?.toggle() }}
    >
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">{children}</div>
        {current && (
          <AudioPlayer
            key={current.path}
            ref={playerRef}
            track={current}
            autoplay={autoplay}
            volume={volume}
            onVolumeChange={setVolume}
            onPlayingChange={setIsPlaying}
            hasPrev={idx > 0}
            hasNext={idx >= 0 && idx < queue.length - 1}
            onPrev={() => {
              if (idx > 0) {
                autoplay.current = true;
                setCurrent(queue[idx - 1]);
              }
            }}
            onNext={() => {
              if (idx >= 0 && idx < queue.length - 1) {
                autoplay.current = true;
                setCurrent(queue[idx + 1]);
              }
            }}
            onClose={() => {
              setCurrent(null);
              setIsPlaying(false);
            }}
          />
        )}
      </div>
    </PlayerContext.Provider>
  );
}
