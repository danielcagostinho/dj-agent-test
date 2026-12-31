// Downloads started from the wishlist or a set, followed from Soulseek into
// Staging: progress while it comes in, then a listen, the quality, the tags
// and file name it'll get, and Add to library.
import { Check, Loader2, Search, Trash2, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type DownloadWant,
  type Transfer,
  soulseekApi,
} from "@/features/soulseek/api";
import { BlockUserButton } from "@/features/soulseek/BlockUser";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { ProgressBar } from "@/features/soulseek/transfers";
import type { Transfers } from "@/features/soulseek/useTransfers";
import { approveStaged } from "@/features/staging/approve";
import { ReviewCard } from "@/features/staging/ReviewCard";
import {
  type ShorterCut,
  replacedNote,
  trashShorterCuts,
} from "@/features/staging/replace";
import { stagingApi } from "@/features/staging/api";
import { type StagingForm } from "@/features/staging/StagingEditor";
import { useEscape } from "@/lib/useEscape";
import { cn } from "@/lib/utils";
import { baseName } from "@/lib/files";
import { COVERS_NATIVE } from "@/lib/nativeView";
import { KEEPS_DOWNLOADS } from "@/features/soulseek/keepsDownloads";

const wanted = (t: Transfer) =>
  t.title
    ? `${t.artist} - ${t.title}${t.version ? ` (${t.version})` : ""}`
    : t.name;

const SLIDE_MS = 250;

/** The Downloads panel, sliding in from the right over the page (nothing
 *  under it resizes: the YouTube player keeps its size). It fills the app's
 *  main row, so it ends above the player bars, which stay usable. A click
 *  anywhere else in the app closes it, except on a player (the set's video,
 *  the bars) or a dialog opened from it; so do ✕, Esc and Downloads in the
 *  sidebar. It stays mounted until it has slid out. */
export function DownloadsDrawer({
  open,
  transfers,
  onClose,
}: {
  open: boolean;
  transfers: Transfers;
  onClose: () => void;
}) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) {
      setMounted(true);
      // Next frame: start off-screen, so the slide animates.
      const raf = requestAnimationFrame(() =>
        requestAnimationFrame(() => setShown(true)),
      );
      return () => cancelAnimationFrame(raf);
    }
    setShown(false);
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const t = window.setTimeout(
      () => setMounted(false),
      reduced ? 0 : SLIDE_MS,
    );
    return () => window.clearTimeout(t);
  }, [open]);
  useClickOutside(open, panel, onClose);
  if (!mounted) return null;
  return (
    <div
      ref={panel}
      className={cn(
        "absolute inset-y-0 right-0 z-overlay flex w-[26rem] max-w-full transition-transform ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        shown ? "translate-x-0" : "translate-x-full",
      )}
      style={{ transitionDuration: `${SLIDE_MS}ms` }}
      aria-hidden={!open}
      // The Soulseek and 1001Tracklists pages are native views drawn above
      // HTML: this tells them to stop where the panel starts.
      {...{ [COVERS_NATIVE]: "" }}
    >
      <DownloadsPanel transfers={transfers} onClose={onClose} />
    </div>
  );
}

/** Close on a press in the app around the panel. Only presses inside the
 *  panel's own row count: dialogs and menus are portalled to <body>, so using
 *  them never closes it. Players and the sidebar's Downloads toggle opt out
 *  with KEEPS_DOWNLOADS (the toggle closes it itself). */
function useClickOutside(
  open: boolean,
  panel: RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      const el = panel.current;
      const target = e.target;
      if (!el || !(target instanceof Element)) return;
      if (el.contains(target) || !el.parentElement?.contains(target)) return;
      if (target.closest(`[${KEEPS_DOWNLOADS}]`)) return;
      close.current();
    }
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, panel]);
}

export function DownloadsPanel({
  transfers,
  onClose,
}: {
  transfers: Transfers;
  onClose: () => void;
}) {
  const [searching, setSearching] = useState<DownloadWant | null>(null);
  useEscape(() => !searching && onClose());
  const { items, reload } = transfers;
  const finished = items.filter((t) =>
    ["approved", "gone", "failed", "unknown"].includes(t.state),
  );
  async function dismiss(ids: string[]) {
    await Promise.all(ids.map((id) => soulseekApi.dismissTransfer(id)));
    await reload();
  }

  // Over the page's right edge; the player bars stay usable while it's open.
  return (
    <>
      <aside
        aria-label="Downloads"
        className="flex h-full w-full flex-col border-l border-border bg-card shadow-2xl shadow-black/50"
      >
        <header className="flex items-start gap-3 border-b border-border/60 px-5 pb-4 pt-9 [-webkit-app-region:no-drag]">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">Downloads</h2>
            <p className="text-xs text-muted-foreground">
              From Soulseek into Staging. Listen, check the details, then add
              each to your library.
            </p>
          </div>
          {finished.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void dismiss(finished.map((t) => t.id))}
            >
              Clear finished
            </Button>
          )}
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex-1 space-y-2 overflow-y-auto p-4">
          {items.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              Nothing downloading. Use Download on a wishlist track or a set's
              tracklist to find it on Soulseek.
            </p>
          ) : (
            items.map((t) => (
              <TransferRow
                key={t.id}
                t={t}
                onDismiss={() => void dismiss([t.id])}
                onChanged={() => void reload()}
                onSearch={() =>
                  setSearching({
                    artist: t.artist,
                    title: t.title,
                    version: t.version,
                    uri: t.uri ?? undefined,
                    setId: t.set_id ?? undefined,
                    // Still in Soulseek (stuck, or failed): the file found
                    // instead takes its place.
                    replacing: {
                      id: t.id,
                      username: t.username,
                      filename: t.filename,
                    },
                  })
                }
              />
            ))
          )}
        </div>
      </aside>
      {searching && (
        <SoulseekSearch
          want={searching}
          onClose={() => {
            setSearching(null);
            void reload();
          }}
        />
      )}
    </>
  );
}

/** How long "In your library as …" shows before the row clears itself. */
const APPROVED_SHOWN_MS = 4000;

function TransferRow({
  t,
  onDismiss,
  onChanged,
  onSearch,
}: {
  t: Transfer;
  onDismiss: () => void;
  onChanged: () => void;
  onSearch: () => void;
}) {
  const ended = ["approved", "gone", "failed", "unknown"].includes(t.state);
  // A download under way can always be stopped (and taken off the list).
  const [cancelling, setCancelling] = useState(false);
  async function cancel() {
    setCancelling(true);
    try {
      await soulseekApi.cancelTransfer(t.id);
    } finally {
      setCancelling(false);
      onChanged();
    }
  }
  // Added to the library: say so for a few seconds, fade, then clear it.
  const [leaving, setLeaving] = useState(false);
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });
  useEffect(() => {
    if (t.state !== "approved") return;
    const fade = window.setTimeout(() => setLeaving(true), APPROVED_SHOWN_MS);
    const clear = window.setTimeout(
      () => dismissRef.current(),
      APPROVED_SHOWN_MS + 150,
    );
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(clear);
    };
  }, [t.state]);
  return (
    <div
      className={cn(
        "rounded-lg border border-border/60 bg-background/40 p-3",
        t.state === "arrived" && "border-sky-500/30",
        leaving && "animate-fade-out",
      )}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium" title={wanted(t)}>
            {wanted(t)}
          </div>
          <div
            className="truncate text-xs text-muted-foreground"
            title={t.filename}
          >
            {t.name} · from {t.username}
          </div>
        </div>
        {(t.state === "queued" || t.state === "downloading") && (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            disabled={cancelling}
            onClick={() => void cancel()}
            title="Stop this download and take it off the list"
          >
            {cancelling && <Loader2 className="h-3 w-3 animate-spin" />}
            Cancel
          </Button>
        )}
        {ended && (
          <button
            onClick={onDismiss}
            aria-label="Take off the list"
            title="Take off the list (the file stays where it is)"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div className="mt-2">
        {["queued", "downloading", "done", "arrived"].includes(t.state) && (
          <div className="mb-2">
            <Progress t={t} />
          </div>
        )}
        {t.state === "queued" || t.state === "downloading" ? (
          t.stuck && <Stuck t={t} onSearch={onSearch} />
        ) : t.state === "done" ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Moving it into Staging…
          </p>
        ) : t.state === "failed" ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-xs text-amber-300">
              Didn’t download{t.reason ? `: ${t.reason}` : ""}.
            </p>
            <BlockUserButton username={t.username} />
            <Button size="sm" variant="outline" onClick={onSearch}>
              <Search className="h-3.5 w-3.5" /> Find another
            </Button>
          </div>
        ) : t.state === "unknown" ? (
          <p className="text-xs text-muted-foreground">
            No longer in Soulseek (it was restarted or the download was
            cancelled).
          </p>
        ) : t.state === "arrived" ? (
          <Review t={t} onChanged={onChanged} />
        ) : t.state === "approved" ? (
          <p className="flex items-center gap-1.5 text-xs text-emerald-300">
            <Check className="h-3.5 w-3.5" /> In your library as{" "}
            {baseName(t.library_path ?? "")}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">No longer in Staging.</p>
        )}
      </div>
    </div>
  );
}

const ordinal = (n: number) =>
  `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** Waiting or stalled for a while: find another file (which takes this one's
 *  place). Cancel is on every download under way. */
function Stuck({ t, onSearch }: { t: Transfer; onSearch: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <p className="min-w-0 flex-1 text-xs text-amber-300">
        {t.state === "queued"
          ? `Still waiting on ${t.username}.`
          : "Nothing's come in for a while."}{" "}
        Find another copy?
      </p>
      <BlockUserButton username={t.username} />
      <Button
        size="sm"
        variant="outline"
        onClick={onSearch}
        title="Search Soulseek again: the file you download instead takes this one's place, and this one is cancelled"
      >
        <Search className="h-3.5 w-3.5" /> Find another
      </Button>
    </div>
  );
}

function Progress({ t }: { t: Transfer }) {
  const finished = ["done", "arrived", "approved"].includes(t.state);
  return (
    <div className="flex items-center gap-2">
      <ProgressBar t={t} className="h-1.5 flex-1" />
      <span
        className={cn(
          "w-28 shrink-0 text-right text-xs tabular-nums",
          finished ? "text-emerald-300" : "text-muted-foreground",
        )}
      >
        {t.state === "queued"
          ? t.queue_place
            ? `${ordinal(t.queue_place)} in their queue`
            : "Waiting in queue"
          : finished
            ? "Downloaded"
            : `${t.percent ?? 0}%`}
      </span>
    </div>
  );
}

/** A download that's in Staging: the review card, and Remove (to the Trash). */
function Review({ t, onChanged }: { t: Transfer; onChanged: () => void }) {
  const path = t.path!;
  const [form, setForm] = useState<StagingForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    // What it'll be saved as: from its tags or name (and the wish it was for).
    void stagingApi.suggestion(path).then(setForm, () =>
      setForm({
        artist: t.artist,
        title: t.title,
        version: t.version,
        genre: "",
      }),
    );
  }, [path, t.artist, t.title, t.version]);

  async function approve(replace: ShorterCut[]) {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      await approveStaged(path, form);
      // In the library: now the shorter cut it replaces goes to the Trash.
      if (replace.length) {
        const gone = await trashShorterCuts(replace, form);
        if (gone < replace.length) setError(replacedNote(replace, gone));
      }
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const ok = await window.djAgent?.trashStagingFile?.(path);
    setRemoving(false);
    if (ok) onChanged();
    else setError("Couldn’t move it to the Trash.");
  }

  return (
    <ReviewCard
      path={path}
      form={form}
      onFormChange={setForm}
      onApprove={(replace) => void approve(replace)}
      offerReplace
      busy={busy}
      error={error}
      approveTitle="Tag it, rename it and move it into your library"
      secondary={
        removing ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            To the Trash?
            <Button
              size="sm"
              className="bg-red-600 text-white hover:bg-red-600/90"
              onClick={() => void remove()}
            >
              Move
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setRemoving(false)}
            >
              Cancel
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-red-300"
            onClick={() => setRemoving(true)}
            title="Not the right file, or poor quality: move it to the Trash"
          >
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
        )
      }
    />
  );
}
