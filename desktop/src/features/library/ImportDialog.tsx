import {
  Check,
  FolderInput,
  Loader2,
  Pause,
  Play,
  ArrowLeft,
  CheckCheck,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { usePlayer } from "@/features/player/PlayerProvider";
import { QualityBadge } from "@/features/library/Quality";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import {
  type ImportItem,
  type QualityReport,
  importApi,
  qualityApi,
} from "@/features/library/api";
import { ReviewCard } from "@/features/staging/ReviewCard";
import { type StagingForm } from "@/features/staging/StagingEditor";
import { type LibraryRow } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Dialog } from "@/components/ui/dialog";

const asRow = (path: string, file: string, format: string): LibraryRow => ({
  artist: "",
  title: file,
  version: "",
  format,
  size_mb: null,
  folder: "",
  file,
  path,
});

function PlayButton({
  path,
  file,
  format,
}: {
  path: string;
  file: string;
  format: string;
}) {
  const { current, isPlaying, play, toggle } = usePlayer();
  const active = current?.path === path;
  return (
    <button
      onClick={() => (active ? toggle() : play(asRow(path, file, format)))}
      title={active && isPlaying ? "Pause" : "Play"}
      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {active && isPlaying ? (
        <Pause className="h-4 w-4" />
      ) : (
        <Play className="h-4 w-4" />
      )}
    </button>
  );
}

/** Quality, checked when shown (a file being compared). */
function QualityOf({ path }: { path: string }) {
  const [r, setR] = useState<QualityReport | null>(null);
  useEffect(() => {
    qualityApi
      .one(path)
      .then((d) => setR(d.report))
      .catch(() => {});
  }, [path]);
  return r ? (
    <span className="flex items-center gap-2">
      <QualityBadge report={r} />
      <span className="text-xs text-muted-foreground">
        cutoff {r.cutoff_khz} kHz
      </span>
    </span>
  ) : (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <Loader2 className="h-3 w-3 animate-spin" /> Checking quality…
    </span>
  );
}

/** The file being imported beside the copies the library already has. */
function Compare({
  item,
  onDecide,
  onClose,
}: {
  item: ImportItem;
  onDecide: (importIt: boolean) => void;
  onClose: () => void;
}) {
  const side = (
    label: string,
    path: string,
    file: string,
    format: string,
    size: number | null,
  ) => (
    <div className="min-w-0 flex-1 rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="flex items-center gap-2">
        <PlayButton path={path} file={file} format={format} />
        <span className="min-w-0 truncate text-sm" title={path}>
          {file}
        </span>
      </div>
      <div className="mt-2 text-xs text-muted-foreground">
        {format.toUpperCase()} · {size ?? "?"} MB
      </div>
      <div className="mt-2">
        <QualityOf path={path} />
      </div>
    </div>
  );
  return (
    <Dialog onClose={onClose} className="max-w-3xl p-6">
      <h2 className="mb-1 text-lg font-semibold">Already in your library</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        {item.artist ? `${item.artist} – ` : ""}
        {item.title}
        {item.version ? ` (${item.version})` : ""}: compare them, then choose.
      </p>
      <div className="flex gap-3">
        {side("New", item.path, item.file, item.format, item.size_mb)}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {item.in_library.map((d) =>
            side("In your library", d.path, d.file, d.format, d.size_mb),
          )}
        </div>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDecide(false)}>
          Skip it
        </Button>
        <Button onClick={() => onDecide(true)}>Import it too</Button>
      </div>
    </Dialog>
  );
}

/** Copy songs from another folder into the library: preview, pick, copy. */
/** How a picked file's review is going. */
type Review = {
  busy?: boolean;
  error?: string | null;
  /** Added: the name it was given in the library. */
  added?: string;
  skipped?: boolean;
};

/**
 * Bringing songs in from another folder, like Staging's review: pick the
 * files (none to start; Select all), then review each one (listen, quality,
 * the name and tags it'll get) and add it, or Approve all. Each is copied
 * in, the copy tagged; the originals are never touched.
 */
export function ImportDialog({
  source,
  onClose,
  onDone,
}: {
  source: string;
  onClose: () => void;
  /** Called as files are added (the library reloads). */
  onDone: (count: number) => void;
}) {
  const [items, setItems] = useState<ImportItem[] | null>(null);
  const [folders, setFolders] = useState<string[]>([""]);
  const [folder, setFolder] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [comparing, setComparing] = useState<ImportItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"pick" | "review">("pick");
  // Each picked file's details (as read, then as edited) and review state.
  const [forms, setForms] = useState<Record<string, StagingForm>>({});
  const [reviews, setReviews] = useState<Record<string, Review>>({});
  const [approvingAll, setApprovingAll] = useState(false);

  useEffect(() => {
    importApi
      .preview(source)
      .then((d) => {
        setItems(d.items);
        setFolders(d.folders);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [source]);

  const toggle = (path: string, on?: boolean) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (on ?? !next.has(path)) next.add(path);
      else next.delete(path);
      return next;
    });

  const already = items?.filter((i) => i.in_library.length).length ?? 0;
  // Narrow the list; Select all / None apply to what's shown.
  const [filter, setFilter] = useState("");
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown =
    items?.filter((i) =>
      words.every((w) =>
        `${i.file} ${i.artist} ${i.title} ${i.version} ${i.folder}`
          .toLowerCase()
          .includes(w),
      ),
    ) ?? [];
  const chosen = items?.filter((i) => picked.has(i.path)) ?? [];
  const pending = chosen.filter(
    (i) => !reviews[i.path]?.added && !reviews[i.path]?.skipped,
  );
  const added = chosen.filter((i) => reviews[i.path]?.added).length;

  const setReview = (path: string, r: Review) =>
    setReviews((cur) => ({ ...cur, [path]: { ...cur[path], ...r } }));

  // Into review: read each picked file's details to start from.
  const fallback = (i: ImportItem): StagingForm => ({
    artist: i.artist,
    title: i.title,
    version: i.version,
    genre: "",
  });
  async function formOf(i: ImportItem): Promise<StagingForm> {
    if (forms[i.path]) return forms[i.path];
    const f = await importApi.suggestion(i.path).catch(() => fallback(i));
    setForms((cur) => ({ ...cur, [i.path]: cur[i.path] ?? f }));
    return f;
  }
  useEffect(() => {
    if (stage !== "review") return;
    for (const i of chosen) if (!forms[i.path]) void formOf(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  async function approve(i: ImportItem) {
    setReview(i.path, { busy: true, error: null });
    try {
      const r = await importApi.approve(i.path, await formOf(i), folder);
      setReview(i.path, { busy: false, added: r.name });
      onDone(1);
    } catch (e) {
      setReview(i.path, {
        busy: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Approve all: the rest, one at a time, with their details as they stand.
  async function approveAll() {
    setApprovingAll(true);
    for (const i of pending) await approve(i);
    setApprovingAll(false);
  }

  return (
    <Dialog
      onClose={onClose}
      className="flex h-[min(44rem,100%)] max-w-4xl flex-col p-6"
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <FolderInput className="h-5 w-5" /> Import into your library
          </h2>
          <p className="truncate text-sm text-muted-foreground" title={source}>
            From {source}. Files are copied: the originals stay as they are.
          </p>
        </div>
        <button
          onClick={onClose}
          title="Close"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {stage === "pick" ? (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">Copy into</span>
              <Select
                size="sm"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
              >
                {folders.map((f) => (
                  <option key={f} value={f}>
                    {f || "Library (top level)"}
                  </option>
                ))}
              </Select>
            </label>
            {already > 0 && (
              <span className="text-xs text-amber-300">
                {already} already in your library: compare before picking
              </span>
            )}
          </div>
          {!!items?.length && (
            <div className="mb-2 flex items-center gap-2">
              <SearchInput
                value={filter}
                onChange={setFilter}
                placeholder="Filter, e.g. an artist"
                size="sm"
                className="w-64"
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => shown.forEach((i) => toggle(i.path, true))}
              >
                Select all
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => shown.forEach((i) => toggle(i.path, false))}
              >
                None
              </Button>
              <span className="ml-auto text-xs text-muted-foreground">
                {picked.size} of {items.length} picked
                {words.length > 0 && ` · showing ${shown.length}`}
              </span>
            </div>
          )}
          {error && <p className="mb-2 text-sm text-red-300">{error}</p>}
          {!items && !error && (
            <p className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Reading the folder…
            </p>
          )}
          {items?.length === 0 && (
            <p className="py-10 text-sm text-muted-foreground">
              No audio files (MP3, FLAC, WAV, AIFF) in that folder.
            </p>
          )}
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-auto rounded-md border border-border/60 p-1">
            {shown.map((i) => (
              <li
                key={i.path}
                className={cn(
                  "flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-accent/40",
                  !picked.has(i.path) && "opacity-60",
                )}
              >
                <input
                  type="checkbox"
                  checked={picked.has(i.path)}
                  onChange={() => toggle(i.path)}
                  className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
                  aria-label={`Pick ${i.file}`}
                />
                <PlayButton path={i.path} file={i.file} format={i.format} />
                <div className="min-w-0 flex-1">
                  <div className="truncate" title={i.path}>
                    {i.file}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {i.folder ? `in ${i.folder} · ` : ""}reads as{" "}
                    {i.artist || "?"} – {i.title}
                    {i.version ? ` (${i.version})` : ""}
                  </div>
                </div>
                <span className="w-12 shrink-0 text-xs uppercase text-muted-foreground">
                  {i.format}
                </span>
                <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {i.size_mb ?? "?"} MB
                </span>
                {i.in_library.length > 0 ? (
                  <button
                    onClick={() => setComparing(i)}
                    className="w-40 shrink-0 rounded-md px-2 py-1 text-right text-xs text-amber-300 hover:bg-accent"
                  >
                    Already in library · Compare
                  </button>
                ) : (
                  <span className="w-40 shrink-0" />
                )}
              </li>
            ))}
          </ul>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => setStage("review")} disabled={!picked.size}>
              Review {picked.size || ""} file{picked.size === 1 ? "" : "s"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="mb-3 flex items-center gap-3 text-sm">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setStage("pick")}
              disabled={approvingAll}
            >
              <ArrowLeft className="h-4 w-4" /> Pick
            </Button>
            <span className="text-muted-foreground">
              {added} of {chosen.length} added into{" "}
              <b>{folder || "your library"}</b>
              {pending.length > 0 && ` · ${pending.length} to review`}
            </span>
            {pending.length > 0 && (
              <Button
                size="sm"
                className="ml-auto"
                onClick={() => void approveAll()}
                disabled={approvingAll}
                title="Add every file still to review, with its details as they stand"
              >
                {approvingAll ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCheck className="h-4 w-4" />
                )}
                Approve all ({pending.length})
              </Button>
            )}
          </div>
          <ul className="min-h-0 flex-1 space-y-2 overflow-auto pr-1">
            {chosen.map((i) => {
              const r = reviews[i.path] ?? {};
              return (
                <li
                  key={i.path}
                  className={cn(
                    "rounded-lg border p-3",
                    r.added ? "border-emerald-500/30" : "border-border/60",
                    r.skipped && "opacity-60",
                  )}
                >
                  <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate" title={i.path}>
                      {i.folder ? `${i.folder}/` : ""}
                      {i.file}
                    </span>
                    {i.in_library.length > 0 && !r.added && (
                      <button
                        onClick={() => setComparing(i)}
                        className="shrink-0 text-amber-300 hover:underline"
                      >
                        Already in library · Compare
                      </button>
                    )}
                  </div>
                  {r.added ? (
                    <p className="flex items-center gap-1.5 text-sm text-emerald-300">
                      <Check className="h-4 w-4" /> Added as {r.added}
                    </p>
                  ) : r.skipped ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      Skipped
                      <button
                        onClick={() => setReview(i.path, { skipped: false })}
                        className="text-xs text-sky-300 hover:underline"
                      >
                        Undo
                      </button>
                    </p>
                  ) : (
                    <ReviewCard
                      path={i.path}
                      form={forms[i.path] ?? null}
                      onFormChange={(f) =>
                        setForms((cur) => ({ ...cur, [i.path]: f }))
                      }
                      onApprove={() => void approve(i)}
                      busy={!!r.busy}
                      error={r.error}
                      approveTitle="Copy it into your library with these details (the original stays as it is)"
                      secondary={
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          onClick={() => setReview(i.path, { skipped: true })}
                          disabled={!!r.busy}
                          title="Leave this one out"
                        >
                          Skip
                        </Button>
                      }
                    />
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex justify-end">
            <Button
              variant={pending.length ? "ghost" : "default"}
              onClick={onClose}
            >
              {pending.length ? "Close" : "Done"}
            </Button>
          </div>
        </>
      )}
      {/* Its own dialog, stacked over this one. */}
      {comparing && (
        <Compare
          item={comparing}
          onClose={() => setComparing(null)}
          onDecide={(importIt) => {
            if (stage === "pick") toggle(comparing.path, importIt);
            else if (!importIt) setReview(comparing.path, { skipped: true });
            setComparing(null);
          }}
        />
      )}
    </Dialog>
  );
}
