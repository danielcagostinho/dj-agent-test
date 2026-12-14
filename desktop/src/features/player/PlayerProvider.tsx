import {
  type ReactNode,
  createContext,
  useContext,
  useRef,
  useState,
} from "react";
import { AudioPlayer, type PlayerHandle } from "@/features/player/AudioPlayer";
import { api, type LibraryRow } from "@/lib/api";
import { clock } from "@/lib/clock";
import { withVersion } from "@/lib/utils";

interface PlayerApi {
  current: LibraryRow | null;
  isPlaying: boolean;
  /** Play a track. Pass the surrounding list as a queue to enable prev/next. */
  play: (row: LibraryRow, queue?: LibraryRow[]) => void;
  toggle: () => void;
  /** Pause. */
  pause: () => void;
  /** Stop and close the player bar (e.g. when a set starts: one player). */
  close: () => void;
  /** What was playing before this track took over (a set, or another track),
   *  offered on the bar as "Back to …" until it's used, the bar closes or a
   *  set starts. */
  setReturnTo: (r: ReturnTo | null) => void;
}

/** Something to go back to from the track player bar. */
export interface ReturnTo {
  /** What it is, e.g. the set's title. */
  title: string;
  /** Where it was left, e.g. "4:26". */
  at?: string;
  image?: string | null;
  /** Stop the track and resume it. */
  resume: () => void;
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
  const [returnTo, setReturnTo] = useState<ReturnTo | null>(null);
  const playerRef = useRef<PlayerHandle>(null);
  // Only the player mount that follows a real user selection should auto-play —
  // a bare remount (dev hot-reload / restore) must stay silent.
  const autoplay = useRef(false);
  // Each selection counts as one play in the history, logged when audio first
  // starts, so pausing and resuming doesn't add more.
  const logged = useRef(false);

  function select(row: LibraryRow) {
    autoplay.current = true;
    logged.current = false;
    setCurrent(row);
  }

  // Where to start the next track (going back to one picks up where it was).
  const startAt = useRef(0);

  function play(row: LibraryRow, q?: LibraryRow[]) {
    // Another track taking over one that was under way: offer the way back.
    // (Prev/Next within a list don't come through here.)
    const prev = current;
    const at = playerRef.current?.time() ?? 0;
    if (prev && prev.path !== row.path && at > 5) {
      const prevQueue = queue;
      setReturnTo({
        title: withVersion(prev.title, prev.version),
        at: clock(at),
        resume: () => {
          setQueue(prevQueue);
          startAt.current = at;
          select(prev);
        },
      });
    }
    if (q) setQueue(q);
    select(row);
  }

  function onPlayingChange(playing: boolean) {
    setIsPlaying(playing);
    if (playing && current && !logged.current) {
      logged.current = true;
      api.recordPlay(current.path).catch(() => {}); // history is best-effort
    }
  }

  const idx = current ? queue.findIndex((r) => r.path === current.path) : -1;

  return (
    <PlayerContext.Provider
      value={{
        current,
        isPlaying,
        play,
        toggle: () => playerRef.current?.toggle(),
        pause: () => playerRef.current?.pause(),
        close: () => {
          setCurrent(null);
          setIsPlaying(false);
          setReturnTo(null);
        },
        setReturnTo,
      }}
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
            onPlayingChange={onPlayingChange}
            hasPrev={idx > 0}
            hasNext={idx >= 0 && idx < queue.length - 1}
            onPrev={() => {
              if (idx > 0) select(queue[idx - 1]);
            }}
            onNext={() => {
              if (idx >= 0 && idx < queue.length - 1) select(queue[idx + 1]);
            }}
            onClose={() => {
              setCurrent(null);
              setIsPlaying(false);
              setReturnTo(null);
            }}
            returnTo={returnTo}
            startAt={startAt}
            onReturn={() => {
              const r = returnTo;
              setReturnTo(null);
              r?.resume();
            }}
          />
        )}
      </div>
    </PlayerContext.Provider>
  );
}
