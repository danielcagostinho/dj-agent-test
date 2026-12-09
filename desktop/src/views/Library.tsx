import { ChevronDown, ChevronUp, Disc3, Pause, Play, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { FolderNotSet } from "@/components/FolderNotSet";
import { usePlayer } from "@/components/PlayerProvider";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type LibraryResponse, type LibraryRow, api } from "@/lib/api";
import { cn } from "@/lib/utils";

type SortKey = "artist" | "title" | "album" | "year" | "format" | "size_mb";
type Sort = { key: SortKey; dir: "asc" | "desc" };

const COLUMNS: { label: string; key: SortKey | null }[] = [
  { label: "", key: null }, // album art + play
  { label: "Artist", key: "artist" },
  { label: "Title", key: "title" },
  { label: "Album", key: "album" },
  { label: "Year", key: "year" },
  { label: "Fmt", key: "format" },
  { label: "MB", key: "size_mb" },
];

/** The sortable value for a cell — null means "empty", which always sorts last. */
function cellValue(r: LibraryRow, key: SortKey): string | number | null {
  if (key === "size_mb") return r.size_mb ?? null;
  const v = r[key] ?? "";
  return v === "" ? null : v;
}

function compareRows(a: LibraryRow, b: LibraryRow, sort: Sort): number {
  const va = cellValue(a, sort.key);
  const vb = cellValue(b, sort.key);
  if (va === null && vb === null) return 0;
  if (va === null) return 1; // empties last, regardless of direction
  if (vb === null) return -1;
  const c = typeof va === "number" ? va - (vb as number) : String(va).localeCompare(String(vb));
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

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-[100px] rounded-lg border border-border bg-card px-4 py-3">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {sub && <div className="text-[10px] text-muted-foreground/70">{sub}</div>}
    </div>
  );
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
  const [sort, setSort] = useState<Sort | null>(null);
  const { current, isPlaying, play, toggle } = usePlayer();

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setData(await api.library());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const formats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of data?.rows ?? []) counts.set(r.format, (counts.get(r.format) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [data]);

  const stats = useMemo(() => {
    const rs = data?.rows ?? [];
    const total = data?.total ?? rs.length;
    const lossless = new Set(["flac", "wav", "aiff", "aif"]);
    const loss = rs.filter((r) => lossless.has(r.format)).length;
    return { total, lossless: loss, losslessPct: total ? Math.round((loss / total) * 100) : 0 };
  }, [data]);

  const rows = useMemo(() => {
    // Word-based search: every typed word must appear somewhere in the track's
    // text (artist/title/version/album/year), so "feel be" matches "Feels
    // Better" and order/partial words don't matter.
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = (data?.rows ?? []).filter((r) => {
      if (fmt !== "all" && r.format !== fmt) return false;
      if (words.length) {
        const hay = `${r.artist} ${r.title} ${r.version} ${r.album ?? ""} ${r.year ?? ""}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    return sort ? [...filtered].sort((a, b) => compareRows(a, b, sort)) : filtered;
  }, [data, query, fmt, sort]);

  function toggleSort(key: SortKey) {
    setSort((s) => (s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between px-8 pt-7">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
          <p className="text-sm text-muted-foreground">Everything you own.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /> Refresh
        </Button>
      </header>

      <div className="flex flex-wrap gap-3 px-8 pt-5">
        <Metric label="Tracks" value={stats.total.toLocaleString()} />
        <Metric label="Lossless" value={`${stats.losslessPct}%`} sub={`${stats.lossless} files`} />
      </div>

      <div className="flex flex-wrap items-center gap-2 px-8 py-4">
        <SearchInput
          value={query}
          onChange={onQueryChange}
          placeholder="Search artist or title…"
          className="w-72"
        />
        <select
          value={fmt}
          onChange={(e) => setFmt(e.target.value)}
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
        >
          <option value="all">All formats</option>
          {formats.map(([f, n]) => (
            <option key={f} value={f}>
              {f.toUpperCase()} ({n})
            </option>
          ))}
        </select>
        <span className="ml-auto text-sm text-muted-foreground">
          {rows.length.toLocaleString()} of {(data?.total ?? 0).toLocaleString()}
        </span>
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
        {!error && !loading && data?.configured && (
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
                  <tr key={r.path} className={cn("group hover:bg-accent/40", active && "bg-primary/5")}>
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
                            active ? "opacity-100" : "opacity-0 group-hover:opacity-100",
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
                    <td className="max-w-[18rem] truncate border-b border-border/60 px-3 py-2">
                      <span className="font-medium">{r.title}</span>
                      {r.version && <span className="text-muted-foreground"> ({r.version})</span>}
                    </td>
                    <td className="max-w-[12rem] truncate border-b border-border/60 px-3 py-2 text-muted-foreground">
                      {r.album}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 tabular-nums text-muted-foreground">
                      {r.year}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 uppercase text-muted-foreground">
                      {r.format}
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 tabular-nums text-muted-foreground">
                      {r.size_mb ?? "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {!error && !loading && rows.length === 0 && data?.configured && (
          <div className="py-10 text-center text-sm text-muted-foreground">No tracks match.</div>
        )}
      </div>
    </div>
  );
}
