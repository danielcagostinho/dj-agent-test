import { Copy, Pause, Play, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { usePlayer } from "@/features/player/PlayerProvider";
import { QualityBadge } from "@/features/library/Quality";
import { Button } from "@/components/ui/button";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type DuplicateGroup, type QualityReport, libraryApi } from "@/features/library/api";
import { type LibraryRow } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The same cut of a track more than once in the library, best copy first.
 *  A copy can be deleted (to the Trash, after confirming). */
export function Duplicates({
  qualityReports,
  onCheck,
}: {
  qualityReports: Record<string, QualityReport>;
  onCheck: (path: string, file: string) => void;
}) {
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { current, isPlaying, play, toggle } = usePlayer();

  // Delete a copy: to the Trash (recoverable), after confirming.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  async function remove(path: string, file: string) {
    setConfirming(null);
    const ok = await window.djAgent?.trashLibraryFile?.(path);
    setNote(
      ok ? `Moved “${file}” to the Trash.` : `Couldn’t delete “${file}”.`,
    );
    if (ok) setVersion((v) => v + 1);
  }

  useEffect(() => {
    libraryApi
      .duplicates()
      .then((d) => setGroups(d.groups))
      .catch((e) => setError(String(e)));
  }, [qualityReports, version]);

  if (error) return <p className="px-8 text-sm text-red-300">{error}</p>;
  if (!groups) return <ListSkeleton rows={6} />;
  if (groups.length === 0)
    return (
      <div className="flex flex-col items-center gap-2 pt-16 text-center text-sm text-muted-foreground">
        <Copy className="h-8 w-8" />
        No duplicates: every file is a different cut.
        <span className="text-xs">
          A remix and its original, or an Extended Mix, count as different
          tracks.
        </span>
      </div>
    );

  return (
    <div className="space-y-4 pb-8">
      {note && <p className="text-xs text-sky-300">{note}</p>}
      <p className="text-sm text-muted-foreground">
        {groups.length} track{groups.length === 1 ? "" : "s"} in your library
        more than once (same song and version, a shared artist). The best copy
        is first and marked <b className="text-emerald-300">Keep</b>. Delete a
        copy with the bin: it goes to the Trash, so it can be put back.
      </p>
      {groups.map((g) => (
        <section
          key={`${g.artist}|${g.title}|${g.version}`}
          className="rounded-lg border border-border/60 bg-card/40 p-3"
        >
          <h3 className="mb-2 text-sm font-medium">
            {g.title}
            {g.version && (
              <span className="text-muted-foreground"> ({g.version})</span>
            )}
            <span className="text-muted-foreground"> · {g.artist}</span>
          </h3>
          <ul className="space-y-1">
            {g.files.map((f) => {
              const active = current?.path === f.path;
              const row: LibraryRow = {
                artist: f.artist,
                title: f.title,
                version: f.version,
                format: f.format,
                size_mb: f.size_mb,
                folder: "",
                file: f.file,
                path: f.path,
              };
              return (
                <li
                  key={f.path}
                  className={cn(
                    "flex items-center gap-3 rounded-md px-2 py-1.5 text-sm",
                    f.recommended_keep && "bg-emerald-500/[0.06]",
                  )}
                >
                  <button
                    onClick={() => (active ? toggle() : play(row))}
                    title={active && isPlaying ? "Pause" : "Play"}
                    className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {active && isPlaying ? (
                      <Pause className="h-4 w-4" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                  </button>
                  <span className="min-w-0 flex-1 truncate" title={f.path}>
                    {f.file}
                  </span>
                  <span className="w-12 shrink-0 text-xs uppercase text-muted-foreground">
                    {f.format}
                  </span>
                  <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {f.size_mb ?? "—"} MB
                  </span>
                  <span className="w-24 shrink-0 text-right">
                    {qualityReports[f.path] ? (
                      <QualityBadge
                        report={qualityReports[f.path]}
                        onClick={() => onCheck(f.path, f.file)}
                      />
                    ) : (
                      <button
                        onClick={() => onCheck(f.path, f.file)}
                        className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        Check
                      </button>
                    )}
                  </span>
                  <span className="w-12 shrink-0 text-right text-xs font-medium text-emerald-300">
                    {f.recommended_keep ? "Keep" : ""}
                  </span>
                  {window.djAgent?.trashLibraryFile &&
                    (confirming === f.path ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <Button
                          size="sm"
                          className="bg-red-600 text-white hover:bg-red-600/90"
                          onClick={() => void remove(f.path, f.file)}
                        >
                          Move to Trash
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirming(null)}
                        >
                          Cancel
                        </Button>
                      </span>
                    ) : (
                      <button
                        onClick={() => setConfirming(f.path)}
                        title="Delete this copy (moves it to the Trash, so it can be put back)"
                        aria-label="Delete"
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    ))}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
