import {
  Maximize2,
  Plus,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { usePlayer } from "@/features/player/PlayerProvider";
import { keepsDownloads } from "@/features/soulseek/keepsDownloads";
import { type SavedSet, setsApi } from "@/features/sets/api";
import { arrowSeek, keyBelongsTo } from "@/features/sets/arrowSeek";
import { open1001 } from "@/features/tracklists/api";
import { clock } from "@/lib/clock";
import { cn } from "@/lib/utils";

// One player for saved sets, owned by the app rather than the Sets view, so a
// set keeps playing while you use the rest of the app. On the Sets page it sits
// in the page's player slot; anywhere else it moves into a
// full-width bar at the bottom, like the library player, with its own
// controls. It's always the same <iframe>, only moved with CSS, so playback
// never restarts. The bar drives the site's player through its postMessage API
// (YouTube's iframe API, SoundCloud's widget API) and listens to it for the
// position, length and play state.

const YT = "https://www.youtube-nocookie.com";
const SC = "https://w.soundcloud.com";

type Status = { playing: boolean; time: number; duration: number };

type SetPlayer = {
  current: SavedSet | null;
  status: Status;
  /** Which tracklist entry is playing (by its timestamp), or -1. */
  trackIndex: number;
  /** The player bar is showing at the bottom (for things that float above it). */
  barShown: boolean;
  /** Load a set into the player; `play` starts it too. */
  load: (set: SavedSet, opts?: { play?: boolean }) => void;
  /** Jump to `at` seconds and play. */
  seek: (at: number) => void;
  /** Play a set from `at` seconds (loading it if need be), highlighting that
   *  track's stretch on the bar's timeline (e.g. a wishlist track, for context). */
  playAt: (set: SavedSet, at: number) => void;
  /** The stretch highlighted on the timeline, if any. */
  highlight: { from: number; to: number | null } | null;
  toggle: () => void;
  close: () => void;
  /** The Sets page's placeholder the full-size player covers, for one set. */
  setSlot: (slot: { el: HTMLElement; setId: string } | null) => void;
};

const Ctx = createContext<SetPlayer | null>(null);

export function useSetPlayer(): SetPlayer {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useSetPlayer outside SetPlayerProvider");
  return ctx;
}

/** A set played without saving it (from search or a pasted link). */
const isPreview = (id: string | undefined) => !!id?.startsWith("preview:");

/** Tell the Sets page its list changed (a previewed set was saved). */
export const SETS_CHANGED = "dj-sets-changed";

/** The tracklist entry playing at `time`: the last one starting at or before it. */
function trackAt(set: SavedSet | null, time: number): number {
  const tracks = set?.tracklist ?? [];
  let found = -1;
  tracks.forEach((t, i) => {
    if (t.at !== null && t.at <= time + 0.5) found = i;
  });
  return found;
}

export function SetPlayerProvider({
  children,
  onExpand,
}: {
  children: ReactNode;
  /** Bring the Sets page back (the bar's expand button). */
  onExpand: () => void;
}) {
  const [current, setCurrent] = useState<SavedSet | null>(null);
  const [slotState, setSlot] = useState<{
    el: HTMLElement;
    setId: string;
  } | null>(null);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  // How much of the player its scrolling page hides (top, right, bottom, left).
  const [clip, setClip] = useState<number[]>([0, 0, 0, 0]);
  const [status, setStatus] = useState<Status>({
    playing: false,
    time: 0,
    duration: 0,
  });
  const [volume, setVolume] = useState(100);
  const frame = useRef<HTMLIFrameElement>(null);
  // Resume points: saved ones (from the set) and this session's.
  const positions = useRef(new Map<string, number>());
  const startAt = useRef(0);
  const autoplay = useRef(false); // start playing as soon as it loads

  // Docked on the Sets page of the set that's playing.
  const pageSlot =
    slotState && slotState.setId === current?.id ? slotState.el : null;
  const docked = !!pageSlot;
  const target = docked ? pageSlot : barSlot;

  // Follow the player's spot (it moves when the page scrolls or resizes).
  useEffect(() => {
    if (!target) return;
    let raf = 0;
    let last = "";
    const scroller = scrollParent(target);
    const tick = () => {
      const r = target.getBoundingClientRect();
      // The player floats over the page, so cut it where the page's scrolling
      // area ends: scrolled up, it slides under the header like the rest.
      const v = scroller?.getBoundingClientRect();
      const c = v
        ? [
            Math.max(0, v.top - r.top),
            Math.max(0, r.right - v.right),
            Math.max(0, r.bottom - v.bottom),
            Math.max(0, v.left - r.left),
          ]
        : [0, 0, 0, 0];
      const key = `${r.top}|${r.left}|${r.width}|${r.height}|${c.join(",")}`;
      if (key !== last) {
        last = key;
        setRect(r);
        setClip(c);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [target]);

  const send = useCallback(
    (command: string, value?: number | unknown[]) => {
      const win = frame.current?.contentWindow;
      if (!win || !current) return;
      if (current.platform === "youtube") {
        const args = Array.isArray(value)
          ? value
          : value === undefined
            ? []
            : [value];
        win.postMessage(
          JSON.stringify({ event: "command", func: command, args }),
          YT,
        );
      } else {
        win.postMessage(
          JSON.stringify(
            value === undefined
              ? { method: command }
              : { method: command, value },
          ),
          SC,
        );
      }
    },
    [current],
  );

  // Ask the player to report its state, once it has loaded.
  const subscribe = useCallback(() => {
    const win = frame.current?.contentWindow;
    if (!win || !current) return;
    if (current.platform === "youtube") {
      win.postMessage(
        JSON.stringify({ event: "listening", id: 1, channel: "widget" }),
        YT,
      );
    } else {
      for (const ev of ["play", "pause", "finish", "playProgress"])
        send("addEventListener", ev as unknown as number);
      send("getDuration");
      // Resume where the user left off (without starting playback).
      if (startAt.current > 5) send("seekTo", startAt.current * 1000);
      if (autoplay.current) send("play");
    }
  }, [current, send]);

  useEffect(() => {
    setStatus({ playing: false, time: 0, duration: 0 });
    if (!current) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      let data: Record<string, unknown>;
      try {
        data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (!data || typeof data !== "object") return;
      if (e.origin === YT) {
        const info = data.info as Record<string, number> | number | undefined;
        if (data.event === "onStateChange" && typeof info === "number") {
          if (info === 1 || info === 2 || info === 0)
            setStatus((s) => ({ ...s, playing: info === 1 }));
        } else if (
          data.event === "infoDelivery" &&
          info &&
          typeof info === "object"
        ) {
          setStatus((s) => ({
            playing:
              info.playerState === undefined
                ? s.playing
                : info.playerState === 1 ||
                  (info.playerState === 3 && s.playing),
            time: info.currentTime ?? s.time,
            duration: info.duration || s.duration,
          }));
        }
      } else if (e.origin === SC) {
        const value = data.value as Record<string, number> | number | undefined;
        if (data.method === "ready") subscribe();
        else if (data.method === "play")
          setStatus((s) => ({ ...s, playing: true }));
        else if (data.method === "pause" || data.method === "finish")
          setStatus((s) => ({ ...s, playing: false }));
        else if (data.method === "getDuration" && typeof value === "number")
          setStatus((s) => ({ ...s, duration: value / 1000 }));
        else if (
          data.method === "playProgress" &&
          value &&
          typeof value === "object"
        )
          setStatus((s) => {
            const time = (value.currentPosition ?? 0) / 1000;
            // A last progress report can arrive just after a pause: only
            // moving forward means it's playing. A jump (the resume seek on
            // load) isn't playing either.
            const step = time - s.time;
            return {
              ...s,
              time,
              playing: step > 0.05 && step < 2 ? true : s.playing,
            };
          });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [current, subscribe]);

  const seek = useCallback(
    (at: number) => {
      if (!current) return;
      if (current.platform === "youtube") {
        send("seekTo", [at, true]);
        send("playVideo");
      } else {
        send("seekTo", at * 1000);
        send("play");
      }
      setStatus((s) => ({ ...s, time: at }));
    },
    [current, send],
  );

  // ← / → anywhere in the app move the set 5s (without starting it), unless
  // the key is for something else: typing, a slider, a menu.
  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || keyBelongsTo(e.target)) return;
      const s = latest.current;
      if (s.id !== current.id) return;
      const at = arrowSeek(e, s.time, s.duration);
      if (at === null) return;
      e.preventDefault();
      if (current.platform === "youtube") send("seekTo", [at, true]);
      else send("seekTo", at * 1000);
      setStatus((st) => ({ ...st, time: at }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, send]);

  const toggle = useCallback(() => {
    if (!current) return;
    if (current.platform === "youtube") {
      send(status.playing ? "pauseVideo" : "playVideo");
    } else {
      send("toggle"); // the widget knows its own state best
    }
    // Show the change at once; the player's own reports then confirm it.
    setStatus((s) => ({ ...s, playing: !s.playing }));
  }, [current, send, status.playing]);

  const [highlight, setHighlight] = useState<{
    setId: string;
    from: number;
    to: number | null;
  } | null>(null);

  const load = useCallback((set: SavedSet, opts?: { play?: boolean }) => {
    setCurrent((cur) => {
      if (cur?.id === set.id) return cur;
      startAt.current = positions.current.get(set.id) ?? set.position ?? 0;
      autoplay.current = !!opts?.play;
      return set;
    });
  }, []);

  // Remember where the user got to, so coming back resumes there: every 10s
  // while playing, on pause, and when switching or closing. Near the end it
  // starts over next time.
  const latest = useRef({ id: "", time: 0, duration: 0 });
  const save = useCallback((id: string, time: number, duration: number) => {
    if (!id || time < 1 || isPreview(id)) return; // previews aren't saved
    const at = duration && time > duration - 30 ? 0 : Math.floor(time);
    positions.current.set(id, at);
    void setsApi.savePosition(id, at, duration).catch(() => {});
  }, []);
  useEffect(() => {
    if (current) latest.current = { id: current.id, ...status };
  }, [current, status]);
  useEffect(() => {
    if (!status.playing || !current) return;
    const timer = window.setInterval(
      () =>
        save(latest.current.id, latest.current.time, latest.current.duration),
      10_000,
    );
    return () => {
      window.clearInterval(timer);
      // Paused, switched or closed: keep the spot.
      save(latest.current.id, latest.current.time, latest.current.duration);
    };
  }, [status.playing, current, save]);

  const [saving, setSaving] = useState(false);
  async function saveCurrent() {
    if (!current) return;
    setSaving(true);
    try {
      const { set } = await setsApi.add(current.url);
      setCurrent((cur) =>
        cur?.embed === current.embed ? { ...set, embed: cur.embed } : cur,
      );
      window.dispatchEvent(new Event(SETS_CHANGED));
    } catch {
      // Leave it playing as a preview; the user can save from the Sets page.
    } finally {
      setSaving(false);
    }
  }

  function changeVolume(v: number) {
    setVolume(v);
    send("setVolume", v);
    if (current?.platform === "youtube") send(v > 0 ? "unMute" : "mute");
  }

  // One player: only one bar at a time. Starting a library track closes the
  // set (its spot is saved, so it resumes when reopened); a set starting to
  // play closes the library track.
  const audio = usePlayer();
  const lastTrack = useRef(audio.current?.path);
  useEffect(() => {
    const path = audio.current?.path;
    if (path && path !== lastTrack.current && current) {
      // Offer the way back on the track's bar, if the set was under way.
      const set = current;
      const at = latest.current.id === set.id ? latest.current.time : 0;
      audio.setReturnTo(
        at > 5
          ? {
              title: set.title,
              at: clock(at),
              image: set.image,
              resume: () => {
                audio.close();
                load(set, { play: true });
              },
            }
          : null,
      );
      setCurrent(null);
    }
    lastTrack.current = path;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audio.current, current]);
  const wasPlaying = useRef(false);
  useEffect(() => {
    if (status.playing && !wasPlaying.current && audio.current) audio.close();
    wasPlaying.current = status.playing;
  }, [status.playing, audio]);

  // Play a moment of a set: jump there if it's the set already playing, else
  // load it to start there (not where it was left).
  const playAt = useCallback(
    (set: SavedSet, at: number) => {
      const next = (set.tracklist ?? [])
        .map((t) => t.at)
        .filter((a): a is number => a !== null && a > at)
        .sort((a, b) => a - b)[0];
      setHighlight({ setId: set.id, from: at, to: next ?? null });
      if (current?.id === set.id) {
        seek(at);
        return;
      }
      positions.current.set(set.id, at);
      startAt.current = at;
      autoplay.current = true;
      setCurrent(set);
    },
    [current, seek],
  );
  const shownHighlight =
    highlight && highlight.setId === current?.id ? highlight : null;

  const trackIndex = trackAt(current, status.time);
  const tracks = current?.tracklist ?? [];
  const starts = tracks.map((t) => t.at).filter((a): a is number => a !== null);
  const prevStart = [...starts].reverse().find((a) => a < status.time - 3);
  const nextStart = starts.find((a) => a > status.time + 0.5);

  // The bar shows once a set has started (on its page too: there the video
  // stays in the page and the bar shows its artwork), and always elsewhere.
  const started = status.playing || status.time > 0;
  const showBar = !!current?.embed && (!docked || started);
  const value: SetPlayer = {
    current,
    status,
    trackIndex,
    barShown: showBar,
    load,
    seek,
    playAt,
    highlight: shownHighlight,
    toggle,
    close: () => setCurrent(null),
    setSlot,
  };

  const playingTrack = trackIndex >= 0 ? tracks[trackIndex] : null;
  const pct = status.duration ? (status.time / status.duration) * 100 : 0;

  return (
    <Ctx.Provider value={value}>
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">{children}</div>
        {showBar && current && (
          <div className="flex items-center gap-3 border-t border-border bg-card/60 px-5 py-3">
            {docked ? (
              current.image ? (
                <img
                  src={current.image}
                  alt=""
                  className="h-[52px] w-[92px] shrink-0 rounded object-cover"
                />
              ) : (
                <div className="h-[52px] w-[92px] shrink-0 rounded bg-black" />
              )
            ) : (
              // The video sits here (the iframe is positioned over this spot).
              <div
                ref={setBarSlot}
                className="h-[52px] w-[92px] shrink-0 rounded bg-black"
              />
            )}
            <button
              onClick={() => prevStart !== undefined && seek(prevStart)}
              disabled={prevStart === undefined}
              title="Previous track"
              className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              onClick={toggle}
              title={status.playing ? "Pause" : "Play"}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
            >
              {status.playing ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="ml-0.5 h-4 w-4" />
              )}
            </button>
            <button
              onClick={() => nextStart !== undefined && seek(nextStart)}
              disabled={nextStart === undefined}
              title="Next track"
              className="shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30"
            >
              <SkipForward className="h-4 w-4" />
            </button>

            <button
              onClick={onExpand}
              title="Open the set"
              className="w-80 min-w-0 shrink text-left"
            >
              {/* The set first; the track playing in it underneath. */}
              <div
                className="truncate text-sm font-medium"
                title={current.title}
              >
                {current.title}
              </div>
              <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <PlatformIcon platform={current.platform} className="h-3 w-3" />
                <span
                  className="truncate"
                  title={
                    playingTrack
                      ? `${playingTrack.artist} - ${playingTrack.title}`
                      : undefined
                  }
                >
                  {playingTrack ? (
                    <>
                      <span className="text-foreground/80">▸ </span>
                      {playingTrack.artist} - {playingTrack.title}
                      {playingTrack.version ? ` (${playingTrack.version})` : ""}
                    </>
                  ) : (
                    (current.author ?? "")
                  )}
                </span>
              </div>
            </button>

            <span className="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
              {clock(status.time)}
            </span>
            <div
              onClick={(e) => {
                if (!status.duration) return;
                const r = e.currentTarget.getBoundingClientRect();
                seek(((e.clientX - r.left) / r.width) * status.duration);
              }}
              className="group relative flex h-[52px] min-w-0 flex-1 cursor-pointer items-center"
              title="Jump to a moment"
            >
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="absolute inset-y-0 left-0 bg-primary"
                  style={{ width: `${pct}%` }}
                />
              </div>
              {/* The track it was opened for (e.g. from the wishlist). */}
              {shownHighlight && status.duration > 0 && (
                <span
                  className="pointer-events-none absolute top-1/2 h-3 -translate-y-1/2 rounded-sm bg-sky-400/40 ring-1 ring-sky-300/70"
                  style={{
                    left: `${(shownHighlight.from / status.duration) * 100}%`,
                    width: `${
                      (((shownHighlight.to ??
                        Math.min(status.duration, shownHighlight.from + 240)) -
                        shownHighlight.from) /
                        status.duration) *
                      100
                    }%`,
                  }}
                />
              )}
              {/* A tick where each track starts. */}
              {status.duration > 0 &&
                starts.map((a) => (
                  <span
                    key={a}
                    className="pointer-events-none absolute top-1/2 h-3 w-px -translate-y-1/2 bg-foreground/40"
                    style={{ left: `${(a / status.duration) * 100}%` }}
                  />
                ))}
            </div>
            <span className="w-14 shrink-0 text-xs tabular-nums text-muted-foreground">
              {status.duration ? clock(status.duration) : "–:––"}
            </span>

            <div className="mr-2 flex w-28 shrink-0 items-center gap-1.5">
              <button
                onClick={() => changeVolume(volume > 0 ? 0 : 100)}
                className="text-muted-foreground hover:text-foreground"
                title={volume > 0 ? "Mute" : "Unmute"}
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
                max={100}
                step={1}
                value={volume}
                onChange={(e) => changeVolume(Number(e.target.value))}
                className="h-1 w-full min-w-0 flex-1 cursor-pointer accent-primary"
                title="Volume"
              />
            </div>

            {isPreview(current.id) && (
              <button
                onClick={() => void saveCurrent()}
                disabled={saving}
                title="Save this set to come back to it"
                className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Save
              </button>
            )}
            {!docked && !isPreview(current.id) && (
              <button
                onClick={onExpand}
                title="Back to the set"
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Maximize2 className="h-4 w-4" />
              </button>
            )}
            <button
              onClick={value.close}
              title="Stop and close"
              className="ml-1 shrink-0 border-l border-border py-1 pl-3 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {current?.embed && rect && (docked || showBar) && (
        <div
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            clipPath: clip.some(Boolean)
              ? `inset(${clip.map((n) => `${n}px`).join(" ")})`
              : undefined,
            // Wholly scrolled away: hidden, but still playing.
            visibility:
              clip[0] + clip[2] >= rect.height ||
              clip[1] + clip[3] >= rect.width
                ? "hidden"
                : undefined,
          }}
          {...keepsDownloads}
          className={cn(
            "fixed z-player overflow-hidden bg-black",
            // (relative children: the click-to-open cover in the bar)
            docked ? "rounded-lg border border-border" : "rounded",
          )}
        >
          {!docked && !isPreview(current.id) && (
            // In the bar, the video is a way back to the set (the bar's
            // buttons play and pause), so clicks don't reach the player.
            <button
              onClick={onExpand}
              title="Open the set"
              aria-label="Open the set"
              className="absolute inset-0 z-10 cursor-pointer"
            />
          )}
          <iframe
            ref={frame}
            // By player URL, not id: saving a previewed set keeps it playing.
            key={current.embed}
            src={
              current.platform === "youtube"
                ? `${current.embed}${startAt.current > 5 ? `&start=${startAt.current}` : ""}${autoplay.current ? "&autoplay=1" : ""}`
                : current.embed
            }
            title={current.title}
            onLoad={subscribe}
            allow="autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
            className="h-full w-full"
          />
        </div>
      )}
    </Ctx.Provider>
  );
}

/** The Sets page's place for the player. The set that's playing shows here at
 *  full size; another set offers to play instead,
 *  so browsing your sets never stops the one you're listening to. */
export function SetPlayerSlot({ set }: { set: SavedSet }) {
  const player = useSetPlayer();
  const ref = useRef<HTMLDivElement>(null);
  const { load, setSlot, current } = player;
  const mine = current?.id === set.id;
  const audio = usePlayer();

  // Nothing playing: this set takes the player (loaded, not started). Not
  // while a library track is up: it just closed the set, and reloading it
  // would take over again.
  useEffect(() => {
    if (!current && !audio.current && set.embed) load(set);
  }, [current, audio.current, set, load]);
  useEffect(() => {
    if (ref.current) setSlot({ el: ref.current, setId: set.id });
    return () => setSlot(null);
  }, [setSlot, set.id]);

  const size = set.platform === "youtube" ? "aspect-video" : "h-[300px]";
  if (!set.embed && set.platform === "apple") {
    // Apple's player can't be driven from the app: its artwork, and a way
    // to listen in Apple Music (the browser hands it to the Music app).
    return (
      <div className="relative flex h-[300px] items-center gap-6 overflow-hidden rounded-lg border border-border bg-black p-6">
        {set.image && (
          <img
            src={set.image}
            alt=""
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-25 blur-xl"
          />
        )}
        {set.image && (
          <img
            src={set.image}
            alt=""
            className="relative h-full shrink-0 rounded-md object-cover shadow-lg"
          />
        )}
        <div className="relative flex min-w-0 flex-col items-start gap-3">
          <a
            href={set.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            <PlatformIcon platform="apple" className="h-4 w-4" />
            Open in Apple Music
          </a>
          <p className="max-w-sm text-xs text-white/70">
            Apple Music mixes play in Apple Music, not inside the app. The
            tracklist, downloads and Rekordbox all work here.
          </p>
        </div>
      </div>
    );
  }
  if (!set.embed && set.platform === "1001") {
    // Only a tracklist: nothing to play, its page on 1001Tracklists.
    return (
      <div className="flex items-center gap-4 rounded-lg border border-border bg-card/40 p-4">
        <PlatformIcon platform="1001" className="h-8 w-8" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Tracklist from 1001Tracklists</p>
          <p className="text-xs text-muted-foreground">
            No mix to play here: compare it with your library, download what you
            don’t have, or send it to Rekordbox.
          </p>
        </div>
        <button
          onClick={() => open1001({ url: set.tracklist_url ?? set.url })}
          className="shrink-0 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-accent"
        >
          Open on 1001Tracklists
        </button>
      </div>
    );
  }
  if (!set.embed) {
    return (
      <div className="flex aspect-video items-center justify-center rounded-lg border border-border bg-card/40 text-sm text-muted-foreground">
        This set can’t be played inside the app.
      </div>
    );
  }
  return (
    <div className="relative">
      <div
        ref={ref}
        className={cn("w-full rounded-lg", size, !mine && "invisible")}
      />
      {!mine && (
        <button
          onClick={() => load(set, { play: true })}
          className="group absolute inset-0 flex flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-border bg-black text-sm"
        >
          {set.image && (
            <img
              src={set.image}
              alt=""
              className="absolute inset-0 h-full w-full object-cover opacity-40 transition-opacity group-hover:opacity-60"
            />
          )}
          <span className="relative rounded-full bg-primary px-4 py-2 font-medium text-primary-foreground">
            {set.position && set.position > 5
              ? `Resume from ${clock(set.position)}`
              : "Play this set"}
          </span>
          {current && (
            <span className="relative max-w-[80%] truncate text-xs text-white/80">
              Stops “{current.title}”
            </span>
          )}
        </button>
      )}
    </div>
  );
}

/** The nearest ancestor that scrolls (where the docked player's slot lives). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY, overflowX } = getComputedStyle(p);
    if (/(auto|scroll)/.test(overflowY + overflowX)) return p;
  }
  return null;
}
