import {
  AudioWaveform,
  ChevronDown,
  ChevronUp,
  Disc3,
  FolderInput,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrivedNote, NewTag, useArrived } from "@/components/ArrivedNote";
import { FolderNotSet } from "@/components/FolderNotSet";
import {
  currentGenres,
  MetadataDialog,
  MetadataMark,
  MetadataReview,
  MetadataScanButtons,
  MetadataScanStatus,
} from "@/features/library/Metadata";
import { useMetadata } from "@/features/library/useMetadata";
import { usePlayer } from "@/features/player/PlayerProvider";
import { Duplicates } from "@/features/library/Duplicates";
import { ImportDialog } from "@/features/library/ImportDialog";
import { TrackDetails } from "@/features/library/TrackDetails";
import { RemixesDialog } from "@/features/library/Remixes";
import { extendedVersion, isExtended } from "@/features/library/extended";
import { SoulseekSearch } from "@/features/soulseek/SoulseekSearch";
import { useFeatures } from "@/lib/useFeatures";
import {
  OPEN_IN_LIBRARY,
  takePendingTrack,
} from "@/features/library/openInLibrary";
import { QualityBadge, QualityDialog } from "@/features/library/Quality";
import { useQuality } from "@/features/library/useQuality";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { SearchInput } from "@/components/ui/search-input";
import { ListSkeleton } from "@/components/ui/skeleton";
import { libraryApi } from "@/features/library/api";
import { rekordboxApi } from "@/features/rekordbox/api";
import { RekordboxGuide } from "@/features/rekordbox/RekordboxGuide";
import { type LibraryResponse, type LibraryRow, api } from "@/lib/api";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { CamelotKey, camelotOrder } from "@/features/library/CamelotKey";
import { cn } from "@/lib/utils";
import { usePolling } from "@/lib/usePolling";
import { tagClass } from "@/components/ui/tag";

type SortKey =
  "artist" | "title" | "album" | "year" | "bpm" | "key" | "format" | "size_mb";
type Sort = { key: SortKey; dir: "asc" | "desc" };

const COLUMNS: { label: string; key: SortKey | null }[] = [
  { label: "", key: null }, // album art + play
  { label: "Artist", key: "artist" },
  { label: "Title", key: "title" },
  { label: "Album", key: "album" },
  { label: "Genre", key: null },
  { label: "Year", key: "year" },
  { label: "BPM", key: "bpm" },
  { label: "Key", key: "key" },
  { label: "Fmt", key: "format" },
  { label: "MB", key: "size_mb" },
  { label: "Quality", key: null }, // spectral-cutoff check
  { label: "", key: null }, // Find remixes / Extended Mix menu (on hover)
];

/** The sortable value for a cell — null means "empty", which always sorts last. */
function cellValue(r: LibraryRow, key: SortKey): string | number | null {
  if (key === "size_mb") return r.size_mb ?? null;
  if (key === "bpm") return r.bpm ?? null;
  if (key === "key") return r.key ? camelotOrder(r.key) : null;
  const v = r[key] ?? "";
  return v === "" ? null : v;
}

function compareRows(a: LibraryRow, b: LibraryRow, sort: Sort): number {
  const va = cellValue(a, sort.key);
  const vb = cellValue(b, sort.key);
  if (va === null && vb === null) return 0;
  if (va === null) return 1; // empties last, regardless of direction
  if (vb === null) return -1;
  const c =
    typeof va === "number"
      ? va - (vb as number)
      : String(va).localeCompare(String(vb));
  return sort.dir === "asc" ? c : -c;
}

/** The track's embedded album art (lazy per row), with a disc placeholder when the
    file has none — most files 404 quietly rather than erroring the row. */
function AlbumArt({ path }: { path: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-secondary text-muted-foreground">
        <Disc3 className="h-4 w-4" />
      </div>
    );
  }
  return (
    <img
      src={api.libraryArtUrl(path)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-9 w-9 max-w-none shrink-0 rounded object-cover"
    />
  );
}

function Metric({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="min-w-[100px] rounded-lg border border-border bg-card px-4 py-3">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {sub && <div className="text-[10px] text-muted-foreground/70">{sub}</div>}
    </div>
  );
}

/** A row's key in the metadata store: its path inside the library, with "/". */
function libraryKey(r: LibraryRow): string {
  const rel = r.folder ? `${r.folder}/${r.file}` : r.file;
  return rel.replace(/\\/g, "/");
}

export function LibraryView({
  query,
  onQueryChange,
  onOpenSettings,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  onOpenSettings: () => void;
}) {
  const [data, setData] = useState<LibraryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fmt, setFmt] = useState<string>("all");
  // Rekordbox: every track, or only those it doesn't have (or has elsewhere).
  const [rb, setRb] = useState<"all" | "out" | "moved">("all");
  // "Send to Rekordbox": the Not in Rekordbox playlist, written for Rekordbox
  // to import (Settings → Rekordbox), and what came of it.
  const [rbSent, setRbSent] = useState<
    "busy" | { tracks: number; setUp: boolean } | { error: string } | null
  >(null);
  const [rbGuide, setRbGuide] = useState(false);
  async function sendToRekordbox() {
    setRbSent("busy");
    try {
      const before = await rekordboxApi.status().catch(() => null);
      const r = await rekordboxApi.writeImport();
      setRbSent({
        tracks:
          r.playlists?.find((p) => p.name === "Not in Rekordbox")?.tracks ?? 0,
        setUp: !!before?.import.written_at,
      });
    } catch (e) {
      setRbSent({ error: e instanceof Error ? e.message : String(e) });
    }
  }
  const [sort, setSort] = useState<Sort | null>(null);
  const { current, isPlaying, play, toggle } = usePlayer();
  const md = useMetadata();
  const arrived = useArrived("library");
  const [mode, setMode] = useState<"tracks" | "review" | "duplicates">(
    "tracks",
  );
  // The catalogue match (Deezer), once the user has confirmed it: fills in
  // album / year where the file's own tags are empty.
  const synced = (r: LibraryRow) => {
    const e = md.entries?.[libraryKey(r)];
    return e?.status === "confirmed" ? e.spotify : null;
  };
  // New until a metadata scan has looked at it (or the app restarts).
  const isNew = (r: LibraryRow) =>
    arrived.isNew(r.path) && !md.entries?.[libraryKey(r)];
  const edits = (r: LibraryRow) => md.entries?.[libraryKey(r)]?.edits;
  const genre = (r: LibraryRow) => {
    const e = md.entries?.[libraryKey(r)];
    if (e?.edits?.genre) return e.edits.genre;
    return e?.status === "confirmed"
      ? currentGenres(e).slice(0, 2).join(", ")
      : "";
  };
  const [editing, setEditing] = useState<string | null>(null);
  const quality = useQuality();
  // Files with a copy elsewhere in the library (same cut): tagged in the list.
  const [dupPaths, setDupPaths] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!data?.configured) return;
    libraryApi
      .duplicates()
      .then((d) =>
        setDupPaths(
          new Set(d.groups.flatMap((g) => g.files.map((f) => f.path))),
        ),
      )
      .catch(() => {});
  }, [data]);
  const [details, setDetails] = useState<LibraryRow | null>(null);
  const [remixesOf, setRemixesOf] = useState<LibraryRow | null>(null);
  const [extendedOf, setExtendedOf] = useState<LibraryRow | null>(null);
  const { features } = useFeatures();
  // A track to show, asked for from elsewhere (openInLibrary): scrolled to,
  // marked for a moment, its details open.
  const [reveal, setReveal] = useState<string | null>(takePendingTrack);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    const take = () => setReveal(takePendingTrack());
    window.addEventListener(OPEN_IN_LIBRARY, take);
    return () => window.removeEventListener(OPEN_IN_LIBRARY, take);
  }, []);
  useEffect(() => {
    if (!reveal || !data) return;
    setReveal(null);
    const row = data.rows.find((r) => r.path === reveal);
    if (!row) return;
    setMode("tracks");
    onQueryChange("");
    setFmt("all");
    setRb("all");
    setDetails(row);
    setShown(row.path);
    requestAnimationFrame(() =>
      document
        .querySelector(`[data-path="${CSS.escape(row.path)}"]`)
        ?.scrollIntoView({ block: "center" }),
    );
    const t = setTimeout(() => setShown(null), 2500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, data]);
  const [importFrom, setImportFrom] = useState<string | null>(null);
  const [checking, setChecking] = useState<LibraryRow | null>(null);

  // `quiet` reloads (the folder changed on its own) keep the list on screen.
  async function load(quiet = false) {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const res = await api.library();
      arrived.note(res.rows.map((r) => r.path));
      setData(res);
    } catch (e) {
      if (!quiet) setError(String(e));
    } finally {
      if (!quiet) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);
  useFolderChanges("library", () => void load(true));
  // BPM/key estimates arrive in the background: refresh quietly as they do.
  const [analysing, setAnalysing] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const analysedSeen = useRef(-1);
  usePolling(
    async () => {
      const a = await api.libraryAnalysis();
      setAnalysing(a.running ? { done: a.done, total: a.total } : null);
      const seen = analysedSeen.current;
      if (a.done !== seen && (a.done - seen >= 20 || !a.running)) {
        if (seen !== -1) void load(true);
        analysedSeen.current = a.done;
      }
      return a.running;
    },
    4000,
    { active: !!data?.configured },
  );

  const formats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of data?.rows ?? [])
      counts.set(r.format, (counts.get(r.format) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [data]);

  const total = data?.total ?? data?.rows.length ?? 0;
  // With a Rekordbox export chosen (Settings): how many it doesn't have.
  const rekordbox = useMemo(() => {
    const all = data?.rows ?? [];
    if (!all.some((r) => r.rekordbox)) return null;
    return {
      out: all.filter((r) => r.rekordbox === "out").length,
      moved: all.filter((r) => r.rekordbox === "moved").length,
    };
  }, [data]);

  const rows = useMemo(() => {
    // Word-based search: every typed word must appear somewhere in the track's
    // text (artist/title/version/album/year), so "feel be" matches "Feels
    // Better" and order/partial words don't matter.
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = (data?.rows ?? []).filter((r) => {
      if (fmt !== "all" && r.format !== fmt) return false;
      if (rb !== "all" && r.rekordbox !== rb) return false;
      if (words.length) {
        const hay =
          `${r.artist} ${r.title} ${r.version} ${r.album ?? ""} ${r.year ?? ""}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    if (sort) return [...filtered].sort((a, b) => compareRows(a, b, sort));
    // Default order: tracks that just arrived first, so they're easy to find.
    const fresh = filtered.filter((r) => isNew(r));
    return fresh.length
      ? [...fresh, ...filtered.filter((r) => !isNew(r))]
      : filtered;
  }, [data, query, fmt, rb, sort, md.entries, arrived.version]);

  function toggleSort(key: SortKey) {
    setSort((s) =>
      s?.key === key
        ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "asc" },
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between px-8 pt-7">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
            Library <ArrivedNote count={arrived.count} />
          </h1>
          <p className="text-sm text-muted-foreground">Everything you own.</p>
        </div>
        <div className="flex gap-2">
          {data?.configured && <MetadataScanButtons md={md} />}
          {data?.configured && window.djAgent?.pickFolder && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                const folder = await window.djAgent?.pickFolder?.();
                if (folder) setImportFrom(folder);
              }}
              title="Copy songs from another folder into your library"
            >
              <FolderInput className="h-4 w-4" /> Import…
            </Button>
          )}
          {data?.configured && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void (quality.progress.running
                  ? quality.stop()
                  : quality.scan())
              }
              title="Check every file's real quality from its spectrum (lossless? 320? a transcode?)"
            >
              {quality.progress.running ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Checking{" "}
                  {quality.progress.done}/{quality.progress.total} · Stop
                </>
              ) : (
                <>
                  <AudioWaveform className="h-4 w-4" /> Check quality
                </>
              )}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />{" "}
            Refresh
          </Button>
        </div>
      </header>
      <MetadataScanStatus md={md} />

      <div className="flex flex-wrap gap-3 px-8 pt-5">
        <Metric label="Tracks" value={total.toLocaleString()} />
        {rekordbox && (
          <button
            onClick={() => {
              setMode("tracks");
              setRb((v) => (v === "out" ? "all" : "out"));
            }}
            title="Tracks in your library that your Rekordbox export doesn't have: click to list them"
            className={cn(
              "rounded-lg text-left ring-sky-400/60 hover:opacity-90",
              rb === "out" && "ring-2",
            )}
          >
            <Metric
              label="Not in Rekordbox"
              value={rekordbox.out.toLocaleString()}
            />
          </button>
        )}
        {analysing && (
          <span
            className="self-end pb-1 text-xs text-muted-foreground"
            title="For tracks without BPM or key tags: estimated from the audio, one at a time"
          >
            Reading BPM and key… {analysing.done}/{analysing.total}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 px-8 py-4">
        <div className="mr-2 flex rounded-md border border-border p-0.5">
          {(["tracks", "review", "duplicates"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={cn(
                "rounded px-3 py-1 text-sm",
                mode === m
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {m === "tracks"
                ? "Tracks"
                : m === "review"
                  ? "Review metadata"
                  : "Duplicates"}
              {m === "review" && md.counts.suggested > 0 && (
                <span className="ml-1.5 rounded-full bg-amber-500/20 px-1.5 text-xs text-amber-300">
                  {md.counts.suggested}
                </span>
              )}
            </button>
          ))}
        </div>
        {mode === "tracks" && (
          <>
            <SearchInput
              value={query}
              onChange={onQueryChange}
              placeholder="Search artist or title…"
              className="w-72"
            />
            <Select value={fmt} onChange={(e) => setFmt(e.target.value)}>
              <option value="all">All formats</option>
              {formats.map(([f, n]) => (
                <option key={f} value={f}>
                  {f.toUpperCase()} ({n})
                </option>
              ))}
            </Select>
            {rekordbox && (
              <Select
                value={rb}
                onChange={(e) => setRb(e.target.value as typeof rb)}
                title="Compared with your Rekordbox export (Settings → Rekordbox)"
              >
                <option value="all">Rekordbox: all</option>
                <option value="out">Not in Rekordbox ({rekordbox.out})</option>
                {rekordbox.moved > 0 && (
                  <option value="moved">
                    Moved since Rekordbox ({rekordbox.moved})
                  </option>
                )}
              </Select>
            )}
            {rekordbox && rb === "out" && (
              <Button
                variant="outline"
                size="sm"
                disabled={rbSent === "busy"}
                onClick={() => void sendToRekordbox()}
                title="Write a Not in Rekordbox playlist (all of them, whatever the search) for Rekordbox to import"
              >
                {rbSent === "busy" && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                Send to Rekordbox
              </Button>
            )}
            {rbSent && rbSent !== "busy" && (
              <span className="text-xs text-muted-foreground">
                {"error" in rbSent
                  ? `Couldn’t write it: ${rbSent.error}`
                  : rbSent.setUp
                    ? `Updated (${rbSent.tracks}): in Rekordbox, refresh rekordbox xml.`
                    : `Written (${rbSent.tracks}).`}{" "}
                {!("error" in rbSent) && (
                  <button
                    onClick={() => setRbGuide(true)}
                    className="text-primary hover:underline"
                  >
                    What next?
                  </button>
                )}
              </span>
            )}
            {rekordbox && rb !== "out" && (
              <button
                onClick={() => setRbGuide(true)}
                title="Keeping Rekordbox in sync, step by step"
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                How syncing works
              </button>
            )}
            {rbGuide && <RekordboxGuide onClose={() => setRbGuide(false)} />}
            <span className="ml-auto text-sm text-muted-foreground">
              {rows.length.toLocaleString()} of{" "}
              {(data?.total ?? 0).toLocaleString()}
            </span>
          </>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-8 pb-8">
        {error && (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
            Couldn’t reach the local API: {error}
          </div>
        )}
        {!error && !loading && data && !data.configured && (
          <FolderNotSet folder="library" onOpenSettings={onOpenSettings} />
        )}
        {!error && loading && <ListSkeleton rows={12} />}
        {mode === "review" && !error && !loading && data?.configured && (
          <MetadataReview md={md} />
        )}
        {mode === "duplicates" && !error && !loading && data?.configured && (
          <Duplicates
            qualityReports={quality.reports}
            onCheck={(path, file) =>
              setChecking(
                data.rows.find((r) => r.path === path) ?? {
                  artist: "",
                  title: file,
                  version: "",
                  format: "",
                  size_mb: null,
                  folder: "",
                  file,
                  path,
                },
              )
            }
          />
        )}
        {mode === "tracks" && !error && !loading && data?.configured && (
          <table className="min-w-full border-separate border-spacing-0 whitespace-nowrap text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                {COLUMNS.map(({ label, key }, i) => (
                  <th
                    key={label || i}
                    onClick={key ? () => toggleSort(key) : undefined}
                    className={cn(
                      "border-b border-border bg-background px-3 py-2 font-medium",
                      key && "cursor-pointer select-none hover:text-foreground",
                    )}
                  >
                    <span className="inline-flex items-center gap-1">
                      {label}
                      {sort?.key === key &&
                        (sort.dir === "asc" ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        ))}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const active = current?.path === r.path;
                const activePlaying = active && isPlaying;
                return (
                  <tr
                    key={r.path}
                    data-path={r.path}
                    // A click on the row (not one of its buttons): its details.
                    onClick={(e) => {
                      if (!(e.target as HTMLElement).closest("button"))
                        setDetails(r);
                    }}
                    className={cn(
                      "group cursor-pointer transition-colors duration-700 hover:bg-accent/40",
                      active && "bg-primary/5",
                      shown === r.path && "bg-emerald-500/15",
                    )}
                  >
                    <td className="w-[3.25rem] border-b border-border/60 px-2 py-1.5">
                      <button
                        onClick={() => (active ? toggle() : play(r, rows))}
                        title={activePlaying ? "Pause" : "Play"}
                        className="relative flex h-9 w-9 items-center justify-center overflow-hidden rounded"
                      >
                        <AlbumArt path={r.path} />
                        <span
                          className={cn(
                            "absolute inset-0 flex items-center justify-center bg-black/45 text-white transition-opacity",
                            active
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100",
                          )}
                        >
                          {activePlaying ? (
                            <Pause className="h-4 w-4" />
                          ) : (
                            <Play className="ml-0.5 h-4 w-4" />
                          )}
                        </span>
                      </button>
                    </td>
                    <td className="max-w-[12rem] truncate border-b border-border/60 px-3 py-2">
                      {r.artist}
                    </td>
                    <td className="max-w-[16rem] truncate border-b border-border/60 px-3 py-2">
                      <span className="font-medium">{r.title}</span>
                      {r.version && (
                        <span className="text-muted-foreground">
                          {" "}
                          ({r.version})
                        </span>
                      )}
                      {isNew(r) && <NewTag />}
                      {r.rekordbox === "out" && (
                        <span
                          className={tagClass("sky", "ml-2")}
                          title="Not in your Rekordbox export: add it in Rekordbox"
                        >
                          Not in Rekordbox
                        </span>
                      )}
                      {r.rekordbox === "moved" && (
                        <span
                          className={tagClass("amber", "ml-2")}
                          title="Rekordbox has this track at another path, so it shows it as missing: relocate it in Rekordbox"
                        >
                          Moved
                        </span>
                      )}
                      {dupPaths.has(r.path) && (
                        <button
                          onClick={() => setMode("duplicates")}
                          title="This track is in your library more than once: see Duplicates"
                          className={tagClass(
                            "amber",
                            "ml-2 hover:bg-amber-500/25",
                          )}
                        >
                          Duplicate
                        </button>
                      )}
                    </td>
                    <td className="max-w-[9rem] truncate border-b border-border/60 px-3 py-2 text-muted-foreground">
                      {edits(r)?.album || r.album || synced(r)?.album}
                    </td>
                    <td
                      className="max-w-[10rem] truncate border-b border-border/60 px-3 py-2 text-muted-foreground"
                      title={genre(r)}
                    >
                      {genre(r)}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 tabular-nums text-muted-foreground">
                      {(
                        edits(r)?.release_date ||
                        r.year ||
                        synced(r)?.release_date
                      )?.slice(0, 4)}
                    </td>
                    <td
                      className={cn(
                        "border-b border-border/60 px-3 py-2 tabular-nums",
                        r.estimated?.includes("bpm")
                          ? "text-muted-foreground/70"
                          : "text-muted-foreground",
                      )}
                      title={
                        r.estimated?.includes("bpm")
                          ? "Estimated from the audio (the file has no BPM tag)"
                          : undefined
                      }
                    >
                      {r.bpm != null &&
                        `${r.estimated?.includes("bpm") ? "~" : ""}${r.bpm}`}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2">
                      {r.key && (
                        <CamelotKey
                          code={r.key}
                          estimated={r.estimated?.includes("key")}
                        />
                      )}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 uppercase text-muted-foreground">
                      {r.format}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 tabular-nums text-muted-foreground">
                      {r.size_mb ?? "—"}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2">
                      {quality.reports[r.path] ? (
                        <QualityBadge
                          report={quality.reports[r.path]}
                          onClick={() => setChecking(r)}
                        />
                      ) : (
                        <button
                          onClick={() => setChecking(r)}
                          title="Check this file's real quality (spectrogram)"
                          className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          Check
                        </button>
                      )}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2">
                      <div className="opacity-0 focus-within:opacity-100 group-hover:opacity-100 [&:has([aria-expanded=true])]:opacity-100">
                        <Menu
                          label="Find other versions"
                          trigger={<Search className="h-4 w-4" />}
                          triggerClassName="h-7 min-w-7"
                          items={[
                            {
                              label: "Find remixes",
                              title:
                                "Other versions of this track (remixes, edits, dubs), from Deezer",
                              onSelect: () => setRemixesOf(r),
                            },
                            features.soulseek &&
                              !isExtended(r.version) && {
                                label: "Find Extended Mix",
                                title: `Search Soulseek for the ${extendedVersion(r.version)}`,
                                onSelect: () => setExtendedOf(r),
                              },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {mode === "tracks" &&
          !error &&
          !loading &&
          rows.length === 0 &&
          data?.configured && (
            <div className="py-10 text-center text-sm text-muted-foreground">
              No tracks match.
            </div>
          )}
      </div>
      {importFrom && (
        <ImportDialog
          source={importFrom}
          onClose={() => setImportFrom(null)}
          onDone={() => void load(true)}
        />
      )}
      {details && (
        <TrackDetails
          row={details}
          extra={{
            album:
              edits(details)?.album ||
              details.album ||
              synced(details)?.album ||
              undefined,
            year:
              (
                edits(details)?.release_date ||
                details.year ||
                synced(details)?.release_date
              )?.slice(0, 4) || undefined,
            genre: genre(details) || undefined,
            label: edits(details)?.label || synced(details)?.label || undefined,
          }}
          quality={quality.reports[details.path]}
          playing={current?.path === details.path && isPlaying}
          onPlay={() =>
            current?.path === details.path ? toggle() : play(details, rows)
          }
          onCheckQuality={() => setChecking(details)}
          onFindRemixes={() => {
            setRemixesOf(details);
            setDetails(null);
          }}
          onFindExtended={
            features.soulseek && !isExtended(details.version)
              ? () => {
                  setExtendedOf(details);
                  setDetails(null);
                }
              : undefined
          }
          metadata={
            <MetadataMark
              entry={md.entries?.[libraryKey(details)]}
              onOpen={() => {
                setEditing(libraryKey(details));
                setDetails(null);
              }}
            />
          }
          onClose={() => setDetails(null)}
        />
      )}
      {extendedOf && (
        <SoulseekSearch
          want={{
            artist: extendedOf.artist,
            title: extendedOf.title,
            version: extendedVersion(extendedOf.version),
          }}
          onClose={() => setExtendedOf(null)}
        />
      )}
      {remixesOf && (
        <RemixesDialog
          artist={remixesOf.artist}
          title={remixesOf.title}
          version={remixesOf.version}
          onClose={() => setRemixesOf(null)}
        />
      )}
      {checking && (
        <QualityDialog
          path={checking.path}
          name={checking.file}
          onClose={() => setChecking(null)}
          onChecked={(rep) => quality.remember(checking.path, rep)}
        />
      )}
      {editing && md.entries?.[editing] && (
        <MetadataDialog
          path={editing}
          entry={md.entries[editing]}
          md={md}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
