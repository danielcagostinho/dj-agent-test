import {
  Check,
  FolderInput,
  Loader2,
  Pause,
  Play,
  Search,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePlayer } from "@/features/player/PlayerProvider";
import { QualityBadge } from "@/features/library/Quality";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { type ImportItem, type QualityReport, importApi, qualityApi } from "@/features/library/api";
import { type SpotifyTrack } from "@/features/spotify/api";
import { wishlistApi } from "@/features/wishlist/api";
import { type LibraryRow } from "@/lib/api";
import { useEscape } from "@/lib/useEscape";
import { cn } from "@/lib/utils";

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
  useEscape(onClose);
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
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-3xl rounded-xl border border-border bg-background p-6 shadow-2xl"
      >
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
      </div>
    </div>,
    document.body,
  );
}

/** Copy songs from another folder into the library: preview, pick, copy. */
export function ImportDialog({
  source,
  onClose,
  onDone,
  preselect = [],
  fromStaging = false,
}: {
  source: string;
  onClose: () => void;
  onDone: (count: number) => void;
  /** Files to start ticked (e.g. the download "Add to library" was clicked on). */
  preselect?: string[];
  /** Importing from the staging folder: offer to remove the originals after. */
  fromStaging?: boolean;
}) {
  useEscape(onClose);
  // From staging the point is usually to move it in: after copying, the
  // staging file goes to the Trash (recoverable). Untick to keep both.
  const [removeAfter, setRemoveAfter] = useState(fromStaging);
  const [items, setItems] = useState<ImportItem[] | null>(null);
  const [folders, setFolders] = useState<string[]>([""]);
  const [folder, setFolder] = useState("");
  const [rename, setRename] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [comparing, setComparing] = useState<ImportItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);

  // Spotify details per file: looked up on request (and straight away for a
  // download opened from Staging). An exact match is used by default.
  const [meta, setMeta] = useState<Record<string, Meta>>({});
  const setOne = (path: string, m: Partial<Meta>) =>
    setMeta((cur) => ({
      ...cur,
      [path]: { ...(cur[path] ?? { state: "idle", use: false }), ...m },
    }));
  async function lookUp(list: ImportItem[]) {
    const queue = list.filter(
      (i) => !meta[i.path] || meta[i.path].state === "failed",
    );
    queue.forEach((i) => setOne(i.path, { state: "looking" }));
    const worker = async () => {
      for (let i = queue.shift(); i; i = queue.shift()) {
        try {
          const r = await wishlistApi.matchLine({
            n: 0,
            line: i.file,
            artist: i.artist,
            title: i.title,
            version: i.version,
            id: false,
          });
          setOne(
            i.path,
            r.match
              ? {
                  state: "found",
                  match: r.match,
                  kind: r.kind,
                  use: r.kind === "exact",
                }
              : { state: "none", use: false },
          );
        } catch {
          setOne(i.path, { state: "failed", use: false });
        }
      }
    };
    await Promise.all([worker(), worker()]);
  }
  useEffect(() => {
    if (!items || !preselect.length) return;
    void lookUp(items.filter((i) => preselect.includes(i.path)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  /** The name a file gets: from its accepted Spotify details, else its own. */
  const nameFor = (i: ImportItem) => {
    const m = meta[i.path];
    if (!rename) return i.file;
    if (m?.use && m.match)
      return tidyName(
        m.match.artist,
        m.match.title,
        // Only the original on Spotify: the file is still its own cut.
        m.kind === "original" ? i.version : m.match.version,
        i.format,
      );
    return i.tidy_name;
  };

  useEffect(() => {
    importApi
      .preview(source)
      .then((d) => {
        setItems(d.items);
        setFolders(d.folders);
        // Nothing starts ticked (the user picks), except what they came for.
        setPicked(
          new Set(
            d.items
              .filter((i) => preselect.includes(i.path))
              .map((i) => i.path),
          ),
        );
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

  async function copy() {
    if (!items) return;
    setCopying(true);
    setError(null);
    try {
      const chosen = items.filter((i) => picked.has(i.path));
      const out = await importApi.copy(
        chosen.map((i) => ({
          path: i.path,
          rename: rename ? nameFor(i) : null,
          spotify: meta[i.path]?.use ? (meta[i.path].match ?? null) : null,
          spotify_match:
            meta[i.path]?.kind === "original" ? "original" : "exact",
        })),
        folder,
      );
      if (removeAfter)
        for (const c of out) await window.djAgent?.trashStagingFile?.(c.from);
      setCopied(out.length);
      onDone(out.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCopying(false);
    }
  }

  const already = items?.filter((i) => i.in_library.length).length ?? 0;
  // Narrow the list; All / None apply to what's shown.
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

  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6 motion-safe:animate-appear"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex h-[min(44rem,100%)] w-full max-w-4xl flex-col rounded-xl border border-border bg-background p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <FolderInput className="h-5 w-5" />{" "}
              {fromStaging ? "Add to your library" : "Import into your library"}
            </h2>
            <p
              className="truncate text-sm text-muted-foreground"
              title={source}
            >
              From {source}. Files are copied: the originals stay where they
              are.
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

        {copied !== null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <Check className="h-10 w-10 text-emerald-400" />
            <p className="text-sm">
              Copied {copied} file{copied === 1 ? "" : "s"} into{" "}
              <b>{folder || "your library"}</b>.
            </p>
            <Button onClick={onClose}>Done</Button>
          </div>
        ) : (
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
              {fromStaging && window.djAgent?.trashStagingFile && (
                <label
                  className="flex cursor-pointer items-center gap-2"
                  title="After copying, move the staging file to the Trash (it can be put back)"
                >
                  <input
                    type="checkbox"
                    checked={removeAfter}
                    onChange={(e) => setRemoveAfter(e.target.checked)}
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                  />
                  Remove from Staging after adding
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={rename}
                  onChange={(e) => setRename(e.target.checked)}
                  className="h-4 w-4 accent-[hsl(var(--primary))]"
                />
                Rename to “Artist - Title (Version)”
              </label>
              {already > 0 && (
                <span className="text-xs text-amber-300">
                  {already} already in your library: compare before ticking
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
                  All
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => shown.forEach((i) => toggle(i.path, false))}
                >
                  None
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!picked.size}
                  onClick={() =>
                    void lookUp(items.filter((i) => picked.has(i.path)))
                  }
                  title="Find each ticked file on Deezer: its details, and a clean name"
                >
                  <Search className="h-4 w-4" /> Look up details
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
              {shown.map((i) => {
                const dup = i.in_library.length > 0;
                return (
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
                      aria-label={`Import ${i.file}`}
                    />
                    <PlayButton path={i.path} file={i.file} format={i.format} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate" title={i.path}>
                        {nameFor(i)}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {rename
                          ? `was ${i.file}`
                          : i.folder
                            ? `in ${i.folder}`
                            : ""}
                        {!rename && !i.folder && (
                          <>
                            Reads as {i.artist || "?"} – {i.title}
                            {i.version ? ` (${i.version})` : ""}
                          </>
                        )}
                      </div>
                    </div>
                    <SpotifyDetails
                      m={meta[i.path]}
                      onUse={(use) => setOne(i.path, { use })}
                      onLookUp={() => void lookUp([i])}
                    />
                    <span className="w-12 shrink-0 text-xs uppercase text-muted-foreground">
                      {i.format}
                    </span>
                    <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                      {i.size_mb ?? "?"} MB
                    </span>
                    {dup ? (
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
                );
              })}
            </ul>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                onClick={() => void copy()}
                disabled={!picked.size || copying}
              >
                {copying && <Loader2 className="h-4 w-4 animate-spin" />}
                Copy {picked.size || ""} file{picked.size === 1 ? "" : "s"}
              </Button>
            </div>
          </>
        )}
      </div>
      {comparing && (
        <Compare
          item={comparing}
          onClose={() => setComparing(null)}
          onDecide={(importIt) => {
            toggle(comparing.path, importIt);
            setComparing(null);
          }}
        />
      )}
    </div>,
    document.body,
  );
}

type Meta = {
  state: "idle" | "looking" | "found" | "none" | "failed";
  match?: SpotifyTrack;
  kind?: "exact" | "original" | null;
  /** Use these details: name the copy from them, and save them as its metadata. */
  use: boolean;
};

/** The library's naming convention (as dj_agent.importer.tidy_name). */
function tidyName(
  artist: string,
  title: string,
  version: string,
  format: string,
) {
  const clean = (x: string) =>
    x
      .replace(/[\\/:]/g, "-")
      .replace(/[?*"<>|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  return `${clean(artist)} - ${clean(title)}${version ? ` (${clean(version)})` : ""}.${format.toLowerCase()}`;
}

/** A file's Spotify match, with a Use toggle; or a Look up button. */
function SpotifyDetails({
  m,
  onUse,
  onLookUp,
}: {
  m?: Meta;
  onUse: (use: boolean) => void;
  onLookUp: () => void;
}) {
  if (!m || m.state === "idle" || m.state === "failed")
    return (
      <button
        onClick={onLookUp}
        title="Find this file on Deezer"
        className="w-48 shrink-0 truncate rounded px-1.5 py-0.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {m?.state === "failed" ? "Couldn’t check Deezer · Retry" : "Look up"}
      </button>
    );
  if (m.state === "looking")
    return (
      <span className="flex w-48 shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> Looking up…
      </span>
    );
  if (m.state === "none" || !m.match)
    return (
      <span className="w-48 shrink-0 text-xs text-muted-foreground">
        Not found on Deezer
      </span>
    );
  const t = m.match;
  return (
    <label
      className="flex w-48 shrink-0 cursor-pointer items-center gap-2"
      title={`${t.artist} – ${t.title}${t.version ? ` (${t.version})` : ""}${t.album ? ` · ${t.album}` : ""}${t.release_date ? ` · ${t.release_date.slice(0, 4)}` : ""}`}
    >
      <input
        type="checkbox"
        checked={m.use}
        onChange={(e) => onUse(e.target.checked)}
        className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--primary))]"
        aria-label="Use these details"
      />
      {t.image ? (
        <img
          src={t.image}
          alt=""
          className="h-7 w-7 shrink-0 rounded object-cover"
        />
      ) : (
        <span className="h-7 w-7 shrink-0 rounded bg-muted" />
      )}
      <span className="min-w-0 text-[11px] leading-tight">
        <span className="block truncate">
          {t.title}
          {t.version ? ` (${t.version})` : ""}
        </span>
        <span className="block truncate text-muted-foreground">
          {m.kind === "original" ? "Original only · " : ""}
          {t.album ?? t.artist}
          {t.release_date ? ` · ${t.release_date.slice(0, 4)}` : ""}
        </span>
      </span>
    </label>
  );
}
