import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { LibraryRow } from "@/lib/api";
import type { ReturnTo } from "@/features/player/PlayerProvider";
import { keepsDownloads } from "@/features/soulseek/keepsDownloads";
import { api } from "@/lib/api";
import { clock } from "@/lib/clock";
import { withVersion } from "@/lib/utils";

export interface PlayerHandle {
  toggle: () => void;
  pause: () => void;
  /** Where it is now (seconds). */
  time: () => number;
}

type WaveData = { low: number[]; mid: number[]; high: number[] };

const BAND = { low: "#2f7ff6", mid: "#e0982f", high: "#eaeaf4" }; // blue / amber / white

interface Props {
  track: LibraryRow;
  /** Set true by a user selection; the player auto-plays once, then clears it. */
  autoplay: React.MutableRefObject<boolean>;
  volume: number;
  onVolumeChange: (v: number) => void;
  onClose: () => void;
  onPlayingChange: (playing: boolean) => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  /** Where to start (seconds), once: going back to a track picks up there. */
  startAt?: React.MutableRefObject<number>;
  /** What was playing before (a set or a track), to go back to. */
  returnTo?: ReturnTo | null;
  onReturn?: () => void;
}

/**
 * Bottom player bar with a Rekordbox-style frequency-coloured waveform: three
 * overlaid band layers (low=blue, mid=amber, high=white), the loudest forming the
 * silhouette. A plain <audio> drives playback; click the waveform to seek. Exposes
 * `toggle()` for the library row button; supports volume + prev/next.
 */
export const AudioPlayer = forwardRef<PlayerHandle, Props>(
  (
    {
      track,
      autoplay,
      volume,
      onVolumeChange,
      onClose,
      onPlayingChange,
      onPrev,
      onNext,
      hasPrev,
      hasNext,
      returnTo,
      onReturn,
      startAt,
    },
    ref,
  ) => {
    const audio = useRef<HTMLAudioElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const wrap = useRef<HTMLDivElement>(null);
    const data = useRef<WaveData | null>(null);
    const lastVolume = useRef(volume || 1);
    const [playing, setPlaying] = useState(false);
    const [time, setTime] = useState(0);
    const [dur, setDur] = useState(0);
    const [error, setError] = useState(false);
    const [ready, setReady] = useState(false);

    useImperativeHandle(
      ref,
      () => ({
        toggle: () => {
          const a = audio.current;
          if (a) a.paused ? a.play() : a.pause();
        },
        pause: () => audio.current?.pause(),
        time: () => audio.current?.currentTime ?? 0,
      }),
      [],
    );

    function draw() {
      const c = canvas.current;
      const box = wrap.current;
      const d = data.current;
      if (!c || !box || !d || d.low.length === 0) return;
      const dpr = window.devicePixelRatio || 1;
      const W = box.clientWidth;
      const H = 52;
      c.width = W * dpr;
      c.height = H * dpr;
      c.style.width = `${W}px`;
      c.style.height = `${H}px`;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, W, H);
      const n = d.low.length;
      const bw = W / n;
      const mid = H / 2;
      for (let i = 0; i < n; i++) {
        // draw shortest → tallest so the loudest band sits on top (the silhouette)
        const bands = [
          { h: d.low[i], c: BAND.low },
          { h: d.mid[i], c: BAND.mid },
          { h: d.high[i], c: BAND.high },
        ].sort((a, b) => a.h - b.h);
        const x = i * bw;
        const w = Math.max(1, bw * 0.85);
        for (const band of bands) {
          if (band.h <= 0) continue;
          const h = Math.max(1, band.h * H * 0.96);
          ctx.fillStyle = band.c;
          ctx.fillRect(x, mid - h / 2, w, h);
        }
      }
    }

    useEffect(() => {
      // Play only if this mount followed a user selection — not a hot-reload/restore.
      if (!autoplay.current) return;
      autoplay.current = false;
      audio.current?.play().catch(() => setPlaying(false));
    }, [autoplay]);

    // keep the element's volume in sync (survives track changes via the Library-held value)
    useEffect(() => {
      if (audio.current) audio.current.volume = volume;
    }, [volume]);

    useEffect(() => {
      let cancelled = false;
      setReady(false);
      api
        .waveform(track.path)
        .then((d) => {
          if (cancelled) return;
          data.current = d;
          setReady(true);
          draw();
        })
        .catch(() => {});
      const onResize = () => draw();
      window.addEventListener("resize", onResize);
      return () => {
        cancelled = true;
        window.removeEventListener("resize", onResize);
      };
    }, [track.path]);

    function seek(e: React.MouseEvent) {
      const box = wrap.current;
      const a = audio.current;
      if (!box || !a || !dur) return;
      const rect = box.getBoundingClientRect();
      a.currentTime =
        Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * dur;
    }

    function toggleMute() {
      if (volume > 0) {
        lastVolume.current = volume;
        onVolumeChange(0);
      } else {
        onVolumeChange(lastVolume.current || 1);
      }
    }

    const pct = dur ? (time / dur) * 100 : 0;

    return (
      <div
        {...keepsDownloads}
        className="flex items-center gap-3 border-t border-border bg-card/60 px-5 py-3"
      >
        <audio
          ref={audio}
          src={api.audioUrl(track.path)}
          onPlay={() => {
            setPlaying(true);
            onPlayingChange(true);
          }}
          onPause={() => {
            setPlaying(false);
            onPlayingChange(false);
          }}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            e.currentTarget.volume = volume;
            setDur(e.currentTarget.duration);
            if (startAt?.current) {
              e.currentTarget.currentTime = startAt.current;
              startAt.current = 0;
            }
          }}
          onEnded={() => (hasNext && onNext ? onNext() : setPlaying(false))}
          onError={() => setError(true)}
        />

        <button
          onClick={onPrev}
          disabled={!hasPrev}
          title="Previous"
          className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30"
        >
          <SkipBack className="h-4 w-4" />
        </button>
        <button
          onClick={() => {
            const a = audio.current;
            if (a) a.paused ? a.play() : a.pause();
          }}
          disabled={error}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
        >
          {playing ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="ml-0.5 h-4 w-4" />
          )}
        </button>
        <button
          onClick={onNext}
          disabled={!hasNext}
          title="Next"
          className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30"
        >
          <SkipForward className="h-4 w-4" />
        </button>

        <div className="w-44 shrink-0 truncate">
          <div className="truncate text-sm font-medium">
            {withVersion(track.title, track.version)}
          </div>
          {/* Skip a meaningless artist — loose/staging files parse a leading track
              number ("06") as the artist. */}
          {track.artist && !/^\d{1,3}$/.test(track.artist.trim()) && (
            <div className="truncate text-xs text-muted-foreground">
              {track.artist}
            </div>
          )}
        </div>

        <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {clock(time)}
        </span>

        {error ? (
          <div className="flex-1 text-sm text-red-300">
            Can’t play this format in-app ({track.format.toUpperCase()}).
          </div>
        ) : (
          <div
            ref={wrap}
            onClick={seek}
            className="relative h-[52px] min-w-0 flex-1 cursor-pointer overflow-hidden rounded"
          >
            <canvas ref={canvas} className="block" />
            {!ready && (
              <div className="absolute inset-0 flex items-center text-xs text-muted-foreground">
                analyzing…
              </div>
            )}
            <div
              className="pointer-events-none absolute inset-y-0 right-0 bg-background/55"
              style={{ width: `${100 - pct}%` }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 w-px bg-white"
              style={{ left: `${pct}%` }}
            />
          </div>
        )}

        <span className="w-10 shrink-0 text-xs tabular-nums text-muted-foreground">
          {clock(dur)}
        </span>

        <div className="flex w-28 shrink-0 items-center gap-1.5">
          <button
            onClick={toggleMute}
            className="text-muted-foreground hover:text-foreground"
          >
            {volume > 0 ? (
              <Volume2 className="h-4 w-4" />
            ) : (
              <VolumeX className="h-4 w-4" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            className="h-1 flex-1 cursor-pointer accent-primary"
            title="Volume"
          />
        </div>

        {returnTo && (
          <button
            onClick={onReturn}
            title={`Stop this track and go back to ${returnTo.title}${returnTo.at ? ` at ${returnTo.at}` : ""}`}
            className="flex max-w-60 shrink-0 items-center gap-2 rounded-md border border-border px-2 py-1 text-left hover:bg-accent"
          >
            <Undo2 className="h-4 w-4 shrink-0 text-primary" />
            {returnTo.image && (
              <img
                src={returnTo.image}
                alt=""
                className="h-[22px] w-[39px] shrink-0 rounded-sm object-cover"
              />
            )}
            <span className="min-w-0">
              <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">
                Back to{returnTo.at ? ` · ${returnTo.at}` : ""}
              </span>
              <span className="block truncate text-xs">{returnTo.title}</span>
            </span>
          </button>
        )}

        <button
          onClick={onClose}
          title="Close player"
          className="ml-2 shrink-0 border-l border-border py-1 pl-3 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  },
);
AudioPlayer.displayName = "AudioPlayer";
