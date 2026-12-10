import { Inbox, Pause, Play, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { ArrivedNote, NewTag, useArrived } from "@/components/ArrivedNote";
import { FolderNotSet } from "@/components/FolderNotSet";
import { usePlayer } from "@/components/PlayerProvider";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type LibraryRow, type StagingRow, api } from "@/lib/api";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { cn } from "@/lib/utils";

// The player speaks LibraryRow; a staging file only has partial info, so fill the
// rest with harmless defaults (the player reads path/title/version/artist/format).
function toPlayerRow(r: StagingRow): LibraryRow {
  return {
    artist: r.artist,
    title: r.title,
    version: r.version ?? "",
    format: r.format,
    size_mb: r.size_mb,
    folder: "",
    file: r.name,
    path: r.path,
  };
}

type Sort = "newest" | "oldest" | "name" | "size";

const SORTS: { id: Sort; label: string }[] = [
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "name", label: "Name (A–Z)" },
  { id: "size", label: "Largest first" },
];

function sortRows(rows: StagingRow[], sort: Sort): StagingRow[] {
  const r = [...rows];
  switch (sort) {
    case "newest":
      return r.sort((a, b) => b.mtime - a.mtime);
    case "oldest":
      return r.sort((a, b) => a.mtime - b.mtime);
    case "name":
      return r.sort((a, b) => a.name.localeCompare(b.name));
    case "size":
      return r.sort((a, b) => (b.size_mb ?? 0) - (a.size_mb ?? 0));
  }
}

export function StagingView({
  onOpenSettings,
}: {
  onOpenSettings: () => void;
}) {
  const { current, isPlaying, play, toggle } = usePlayer();
  const [rows, setRows] = useState<StagingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [configured, setConfigured] = useState(true);
  const [sort, setSort] = useState<Sort>("newest");

  const arrived = useArrived("staging");

  // `quiet` reloads (the folder changed on its own) keep the list on screen.
  async function load(quiet = false) {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const res = await api.staging();
      arrived.note(res.rows.map((r) => r.path));
      setConfigured(res.configured);
      setRows(res.rows);
    } catch (e) {
      if (!quiet) setError(String(e));
    } finally {
      if (!quiet) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);
  useFolderChanges("staging", () => void load(true));

  const sorted = sortRows(rows, sort);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between px-8 pt-7">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
            Staging <ArrivedNote count={arrived.count} />
          </h1>
          <p className="text-sm text-muted-foreground">
            What’s in the folder you download new music to, before it goes into
            your library.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select
            size="sm"
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
          >
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />{" "}
            Refresh
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-2 overflow-auto px-8 py-6">
        {loading && <ListSkeleton rows={6} />}
        {error && (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
            {error}
          </div>
        )}
        {!loading && !error && !configured && (
          <FolderNotSet folder="staging" onOpenSettings={onOpenSettings} />
        )}
        {!loading && !error && configured && rows.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <Inbox className="h-8 w-8" />
            <div>Nothing in your staging folder yet.</div>
          </div>
        )}

        {!loading &&
          sorted.map((r) => {
            const active = current?.path === r.path;
            const activePlaying = active && isPlaying;
            return (
              <div
                key={r.path}
                className="rounded-lg border border-border/60 bg-card/40 px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  <Button
                    variant="secondary"
                    size="icon"
                    title={activePlaying ? "Pause" : "Play"}
                    onClick={() =>
                      active
                        ? toggle()
                        : play(toPlayerRow(r), sorted.map(toPlayerRow))
                    }
                  >
                    {activePlaying ? (
                      <Pause className="h-4 w-4" />
                    ) : (
                      <Play className="ml-0.5 h-4 w-4" />
                    )}
                  </Button>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">
                      {r.name}
                      {arrived.isNew(r.path) && <NewTag />}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[
                        r.format.toUpperCase(),
                        r.size_mb ? `${r.size_mb} MB` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
}
