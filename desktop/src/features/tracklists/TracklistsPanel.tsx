import {
  ArrowLeft,
  ArrowRight,
  Check,
  ClipboardCopy,
  Loader2,
  LogIn,
  RotateCw,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  TracklistsState,
  TracklistsTarget,
} from "@/features/tracklists/api";
import { cn } from "@/lib/utils";
import { nativeViewRect } from "@/lib/nativeView";

/** 1001Tracklists inside the app: a toolbar, and a space the page (a view the
 *  main process lays over the window) is drawn into. Covers the main area; the
 *  sidebar and player bars stay. Closing it returns to where you were. */
export function TracklistsPanel({
  target,
  onImport,
  onClose,
}: {
  /** Opened from a set or the wishlist: offer to import straight there. */
  target: TracklistsTarget | null;
  onImport: (text: string, url: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const savePage = target?.kind === "save";
  const [state, setState] = useState<TracklistsState | null>(null);
  const bridge = window.djAgent;

  useEffect(() => bridge?.onTracklistsState?.(setState), [bridge]);

  // Keep the page over the space (it moves when the window resizes, or the
  // player bars come and go); take it away when the panel closes.
  useEffect(() => {
    const el = area.current;
    if (!el || !bridge?.setTracklistsBounds) return;
    let raf = 0;
    let last = "";
    const tick = () => {
      // Short of the Downloads panel when it's open (see lib/nativeView.ts).
      const r = nativeViewRect(el);
      const key = `${r.x}|${r.y}|${r.width}|${r.height}`;
      if (key !== last) {
        last = key;
        bridge.setTracklistsBounds?.(r);
      }
      raf = requestAnimationFrame(tick);
    };
    // Opened as the Tracklists page (not from a set or the wishlist, which
    // open the site themselves): the page must exist before it's placed.
    let gone = false;
    const ready = savePage ? bridge.open1001?.({}) : undefined;
    void Promise.resolve(ready).then(() => {
      if (!gone) tick();
    });
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      bridge.setTracklistsBounds?.(null);
    };
  }, [bridge, savePage]);

  const onTracklist = /\/tracklist\//.test(state?.url ?? "");
  const [copying, setCopying] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setNote(null), [state?.url]);

  async function copy() {
    setCopying(true);
    const r = (await bridge?.copyTracklist?.()) ?? { error: "failed" };
    setCopying(false);
    if (target && r.text) {
      try {
        await onImport(r.text, r.url ?? state?.url ?? "");
      } catch (e) {
        setNote({
          ok: false,
          text: `Couldn't save it: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
      return;
    }
    setNote(
      r.lines !== undefined
        ? {
            ok: true,
            text: `Copied ${r.lines} tracks. Close this and click Paste from clipboard.`,
          }
        : {
            ok: false,
            text:
              r.error === "no-export" || r.error === "failed"
                ? "Couldn't copy: sign in to 1001Tracklists (top of the page) and try again."
                : "Couldn't copy this tracklist. Try Tracklist Actions → export.",
          },
    );
  }

  const nav = (action: "back" | "forward" | "reload") =>
    bridge?.tracklistsNav?.(action);
  const btn =
    "rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent";

  return (
    <div className="absolute inset-0 z-overlay flex flex-col bg-background pt-7">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-3">
        <button
          onClick={() => nav("back")}
          disabled={!state?.canGoBack}
          title="Back"
          className={btn}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <button
          onClick={() => nav("forward")}
          disabled={!state?.canGoForward}
          title="Forward"
          className={btn}
        >
          <ArrowRight className="h-4 w-4" />
        </button>
        <button onClick={() => nav("reload")} title="Reload" className={btn}>
          {state?.loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RotateCw className="h-4 w-4" />
          )}
        </button>
        <div className="mx-2 min-w-0 flex-1 truncate text-sm">
          <span className="font-medium">1001Tracklists</span>
          {state?.title && (
            <span className="text-muted-foreground">
              {" "}
              · {state.title.replace(/\s*[|⋅·-]\s*1001Tracklists.*$/i, "")}
            </span>
          )}
        </div>
        {state?.signedIn === false && (
          <Button
            size="sm"
            onClick={() => void bridge?.open1001?.({ signin: true })}
            title="Copying tracklists needs a free 1001Tracklists account; you stay signed in"
          >
            <LogIn className="h-3.5 w-3.5" /> Log in / Sign up
          </Button>
        )}
        {state?.signedIn === true && (
          <span className="flex items-center gap-1 text-xs text-emerald-300">
            <Check className="h-3.5 w-3.5" /> Signed in
          </span>
        )}
        {note && (
          <span
            className={cn(
              "max-w-[22rem] truncate text-xs",
              note.ok ? "text-emerald-300" : "text-amber-300",
            )}
            title={note.text}
          >
            {note.text}
          </span>
        )}
        <Button
          size="sm"
          variant={target ? "default" : "outline"}
          disabled={!onTracklist || copying || state?.signedIn === false}
          onClick={() => void copy()}
          title={
            state?.signedIn === false
              ? "Log in to 1001Tracklists first: copying tracklists needs an account"
              : onTracklist && target?.kind === "save"
                ? "Save this tracklist in Sets, to compare with your library, download what you don't have and send to Rekordbox"
                : onTracklist
                  ? "Copy this set's tracklist (the site's own export) to paste into a set or the wishlist"
                  : "Open a set's tracklist page first"
          }
          className="ml-2"
        >
          {copying ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ClipboardCopy className="h-3.5 w-3.5" />
          )}
          {target?.kind === "save"
            ? "Save tracklist"
            : target?.kind === "set"
              ? "Import to this set"
              : target?.kind === "wishlist"
                ? "Import to wishlist"
                : "Copy tracklist"}
        </Button>
        <button
          onClick={onClose}
          title="Close and go back"
          className="ml-2 flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-accent"
        >
          <X className="h-3.5 w-3.5" /> Close
        </button>
      </div>
      <div ref={area} className="min-h-0 flex-1 bg-[#111]" />
    </div>
  );
}
