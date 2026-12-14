// Downloads started from the wishlist or a set, followed from Soulseek into
// Staging: progress while it comes in, then a listen, the quality, the tags
// and file name it'll get, and Add to library.
import {
  Check,
  ChevronDown,
  Loader2,
  Pause,
  Play,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type QualityReport, qualityApi } from "@/features/library/api";
import { QualityBadge, QualityDialog } from "@/features/library/Quality";
import { usePlayer } from "@/features/player/PlayerProvider";
import {
  type DownloadWant,
  type Transfer,
  soulseekApi,
} from "@/features/soulseek/api";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { ProgressBar } from "@/features/soulseek/transfers";
import type { Transfers } from "@/features/soulseek/useTransfers";
import { approveStaged } from "@/features/staging/approve";
import { stagingApi } from "@/features/staging/api";
import {
  type StagingForm,
  StagingEditor,
} from "@/features/staging/StagingEditor";
import { useEscape } from "@/lib/useEscape";
import { cn } from "@/lib/utils";
import { baseName, extOf, trackFileName } from "@/lib/files";
import { COVERS_NATIVE } from "@/lib/nativeView";

const wanted = (t: Transfer) =>
  t.title
    ? `${t.artist} - ${t.title}${t.version ? ` (${t.version})` : ""}`
    : t.name;

const SLIDE_MS = 250;

/** The Downloads panel, sliding in from the right over the page (nothing
 *  under it resizes: the YouTube player keeps its size). It fills the app's
 *  main row, so it ends above the player bars, which stay usable; clicking
 *  the page doesn't close it (✕, Esc or Downloads in the sidebar do). It stays
 *  mounted until it has slid out. */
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
  if (!mounted) return null;
  return (
    <div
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

  // Docked beside the page (not over it): the page and the player bar stay
  // usable while it's open. Closed with ✕, Esc, or Downloads in the sidebar.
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
  return (
    <div
      className={cn(
        "rounded-lg border border-border/60 bg-background/40 p-3",
        t.state === "arrived" && "border-sky-500/30",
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
        {t.state === "queued" || t.state === "downloading" ? null : t.state ===
          "done" ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Moving it into Staging…
          </p>
        ) : t.state === "failed" ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-xs text-amber-300">
              Didn’t download{t.reason ? `: ${t.reason}` : ""}.
            </p>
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
          ? "Waiting in queue"
          : finished
            ? "Downloaded"
            : `${t.percent ?? 0}%`}
      </span>
    </div>
  );
}

/** A download that's in Staging: listen, quality, details, Add to library. */
function Review({ t, onChanged }: { t: Transfer; onChanged: () => void }) {
  const path = t.path!;
  const ext = extOf(path);
  const { current, isPlaying, play, toggle } = usePlayer();
  const playing = current?.path === path;
  const [form, setForm] = useState<StagingForm | null>(null);
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState<QualityReport | null>(null);
  const [checking, setChecking] = useState(false);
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
    void qualityApi.one(path).then(
      (q) => setReport(q.report),
      () => undefined,
    );
  }, [path, t.artist, t.title, t.version]);

  function listen() {
    if (playing) return toggle();
    play({
      artist: form?.artist ?? t.artist,
      title: form?.title ?? t.title,
      version: form?.version ?? t.version,
      format: ext,
      size_mb: null,
      folder: "",
      file: baseName(path),
      path,
    });
  }

  async function approve() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      await approveStaged(path, form);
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
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <button
          onClick={listen}
          aria-label={playing && isPlaying ? "Pause" : "Listen"}
          title={playing && isPlaying ? "Pause" : "Listen"}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary hover:bg-primary/25"
        >
          {playing && isPlaying ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="ml-0.5 h-4 w-4" />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Will be saved as
          </div>
          <div
            className="truncate text-sm"
            title={form ? trackFileName(form, ext) : ""}
          >
            {form ? trackFileName(form, ext) : "…"}
          </div>
        </div>
        {report ? (
          <QualityBadge report={report} onClick={() => setChecking(true)} />
        ) : (
          <span className="text-[10px] uppercase text-muted-foreground">
            {ext}
          </span>
        )}
      </div>
      {editing && form && (
        <StagingEditor
          name={baseName(path)}
          ext={ext}
          form={form}
          onChange={setForm}
        />
      )}
      {error && <p className="text-xs text-red-300">{error}</p>}
      {removing ? (
        <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
          Move this file to the Trash?
          <Button
            size="sm"
            className="bg-red-600 text-white hover:bg-red-600/90"
            onClick={() => void remove()}
          >
            Move to Trash
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRemoving(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setEditing((e) => !e)}
            disabled={!form}
            title="Check the artist, title, version and genre it's tagged with"
          >
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 transition-transform",
                editing && "rotate-180",
              )}
            />
            {editing ? "Hide details" : "Check details"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-red-300"
            onClick={() => setRemoving(true)}
            title="Not the right file, or poor quality: move it to the Trash"
          >
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => void approve()}
            disabled={!form || busy}
            title="Tag it, rename it and move it into your library"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Add to
            library
          </Button>
        </div>
      )}
      {checking && (
        <QualityDialog
          path={path}
          name={baseName(path)}
          onClose={() => setChecking(false)}
          onChecked={setReport}
        />
      )}
    </div>
  );
}
