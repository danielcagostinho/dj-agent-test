// Settings → Rekordbox: choose Rekordbox's exported collection, so the
// Library can show which tracks it doesn't have yet.
import { ChevronDown, FileCode2, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type RekordboxStatus, rekordboxApi } from "@/features/rekordbox/api";
import { baseName } from "@/lib/files";
import { ago } from "@/lib/time";

export function RekordboxSettings() {
  const [status, setStatus] = useState<RekordboxStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);

  const load = useCallback(
    () =>
      rekordboxApi
        .status()
        .then(setStatus)
        .catch(() => {}),
    [],
  );
  useEffect(() => void load(), [load]);

  async function choose() {
    const path = await rekordboxApi.pick();
    if (!path) return;
    await save(path);
  }

  async function save(path: string | null) {
    setBusy(true);
    setError(null);
    try {
      await rekordboxApi.setExport(path);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const missing = status?.missing ?? [];
  return (
    <div className="mt-8 space-y-2">
      <label className="block text-xs text-muted-foreground">Rekordbox</label>
      <div className="rounded-lg border border-border bg-card p-4 text-sm">
        {!status?.path ? (
          <>
            <p className="text-muted-foreground">
              See which tracks in your library aren’t in Rekordbox yet. In
              Rekordbox, choose{" "}
              <span className="text-foreground">
                File → Export Collection in xml format
              </span>
              , save it anywhere, then choose that file here. The app only
              reads it; Rekordbox itself is never changed.
            </p>
            <Button
              className="mt-3"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void choose()}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileCode2 className="h-4 w-4" />
              )}
              Choose the export…
            </Button>
          </>
        ) : (
          <>
            <div className="flex items-start gap-3">
              <FileCode2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={status.path}>
                  {baseName(status.path)}
                </div>
                {status.error ? (
                  <p className="text-xs text-red-300">
                    Couldn’t read it: export it again from Rekordbox, or choose
                    another file.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {(status.tracks ?? 0).toLocaleString()} tracks · exported{" "}
                    {status.exported_at ? ago(status.exported_at) : "?"}
                  </p>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void choose()}
              >
                Change…
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void save(null)}
                title="Stop comparing the library with Rekordbox"
              >
                Forget
              </Button>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              After adding tracks in Rekordbox, export the collection again to
              the same file: the Library picks it up by itself.
            </p>
            {missing.length > 0 && (
              <div className="mt-3">
                <button
                  onClick={() => setShowMissing((v) => !v)}
                  className="flex items-center gap-1 text-xs text-amber-300 hover:text-amber-200"
                >
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${showMissing ? "" : "-rotate-90"}`}
                  />
                  {missing.length === 500 ? "500+" : missing.length} tracks in
                  Rekordbox point at files that are gone
                </button>
                {showMissing && (
                  <ul className="mt-2 max-h-48 space-y-0.5 overflow-auto rounded-md bg-background/60 p-2 text-xs text-muted-foreground">
                    {missing.map((p) => (
                      <li key={p} className="truncate" title={p}>
                        {baseName(p)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
        {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
      </div>
    </div>
  );
}
