// Settings → Rekordbox: choose Rekordbox's exported collection, so the
// Library can show which tracks it doesn't have yet.
import {
  Check,
  ChevronDown,
  Copy,
  FileCode2,
  ListMusic,
  Loader2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type CuePrefs,
  type RekordboxImport,
  type RekordboxStatus,
  rekordboxApi,
} from "@/features/rekordbox/api";
import { RekordboxCues } from "@/features/rekordbox/RekordboxCues";
import { RekordboxGuide } from "@/features/rekordbox/RekordboxGuide";
import { baseName } from "@/lib/files";
import { ago } from "@/lib/time";

export function RekordboxSettings() {
  const [status, setStatus] = useState<RekordboxStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const [guide, setGuide] = useState(false);

  const load = useCallback(
    () =>
      rekordboxApi
        .status()
        .then(setStatus)
        .catch(() => {}),
    [],
  );
  useEffect(() => void load(), [load]);
  // While cues are being found, follow along (the file is written after).
  const scanning = !!status?.import.cue_scan.running;
  useEffect(() => {
    if (!scanning) return;
    const id = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(id);
  }, [scanning, load]);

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
      <div className="flex items-baseline justify-between">
        <label className="block text-xs text-muted-foreground">Rekordbox</label>
        <button
          onClick={() => setGuide(true)}
          className="text-xs text-primary hover:underline"
        >
          How syncing works
        </button>
      </div>
      {guide && (
        <RekordboxGuide
          onClose={() => setGuide(false)}
          onChange={() => void load()}
        />
      )}
      <div className="rounded-lg border border-border bg-card p-4 text-sm">
        {!status?.path ? (
          <>
            <p className="text-muted-foreground">
              See which tracks in your library aren’t in Rekordbox yet. In
              Rekordbox, choose{" "}
              <span className="text-foreground">
                File → Export Collection in xml format
              </span>
              , save it anywhere, then choose that file here. The app only reads
              it; Rekordbox itself is never changed.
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
      {status && (
        <RekordboxPlaylists
          state={status.import}
          hasExport={!!status.path && !status.error}
          onWritten={() => void load()}
        />
      )}
    </div>
  );
}

/** The app's playlists file for Rekordbox: what's in it, where it is, how to
 *  point Rekordbox at it once, and writing it again. */
function RekordboxPlaylists({
  state,
  hasExport,
  onWritten,
}: {
  state: RekordboxImport;
  hasExport: boolean;
  onWritten: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [written, setWritten] = useState<RekordboxImport["playlists"]>();
  const [copied, setCopied] = useState(false);

  async function write() {
    setBusy(true);
    setError(null);
    try {
      setWritten((await rekordboxApi.writeImport()).playlists);
      onWritten();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function change(send: () => Promise<RekordboxImport>) {
    setBusy(true);
    setError(null);
    try {
      setWritten((await send()).playlists);
      onWritten();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  // Cues found in the background: the file was written again, so the list.
  const scanning = state.cue_scan.running;
  const wasScanning = useRef(scanning);
  useEffect(() => {
    if (wasScanning.current && !scanning && written)
      void rekordboxApi.writeImport().then((r) => setWritten(r.playlists));
    wasScanning.current = scanning;
  }, [scanning, written]);
  const keepMissing = (on: boolean) =>
    change(() => rekordboxApi.setMissing(on));
  const setCues = (prefs: CuePrefs) =>
    change(() => rekordboxApi.setCues(prefs));

  function copy() {
    void navigator.clipboard.writeText(state.path).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div className="rounded-lg border border-border bg-card p-4 text-sm">
      <div className="flex items-start gap-3">
        <ListMusic className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Playlists for Rekordbox</div>
          <p className="mt-1 text-muted-foreground">
            The app writes playlists for Rekordbox to import:{" "}
            {hasExport ? (
              <span className="text-foreground">Not in Rekordbox</span>
            ) : (
              "Not in Rekordbox (once you choose an export above)"
            )}
            , and each set you send from its tracklist’s ⋯ menu (
            {state.sets.length === 0
              ? "none yet"
              : `${state.sets.length} so far`}
            ). It writes its own file; Rekordbox’s library is never changed.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void write()}
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {state.written_at ? "Update" : "Write playlists"}
        </Button>
      </div>
      <label className="ml-7 mt-3 flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={state.missing}
          disabled={busy}
          onChange={(e) => void keepMissing(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
        />
        <span>
          <span className="block text-sm text-foreground">
            Include tracks I don’t have yet, and IDs
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            A sent set keeps every track in its place. A gap is one of two
            placeholders, repeated where it falls: “[Missing] Not downloaded
            yet” (red) for a track you don’t have, “[ID] …” (purple) for an ID.
            They’re short silent files in the app’s own folder, so your
            Rekordbox collection gets just those two. Send the set again once
            you have more.
          </span>
        </span>
      </label>
      <RekordboxCues
        state={state}
        busy={busy}
        onChange={(p) => void setCues(p)}
      />
      {written && (
        <ul className="ml-7 mt-2 space-y-0.5 text-xs text-muted-foreground">
          {written.length === 0 ? (
            <li>Nothing to write yet.</li>
          ) : (
            written.map((p) => (
              <li key={p.name}>
                <span className="text-foreground">{p.name}</span> · {p.tracks}{" "}
                {p.tracks === 1 ? "track" : "tracks"}
                {(p.missing > 0 || p.ids > 0) &&
                  ` (${[
                    p.missing && `${p.missing} not downloaded yet`,
                    p.ids && `${p.ids} ${p.ids === 1 ? "ID" : "IDs"}`,
                  ]
                    .filter(Boolean)
                    .join(", ")})`}
                {p.cued > 0 &&
                  ` · cues on ${p.cued} new ${p.cued === 1 ? "track" : "tracks"}`}
              </li>
            ))
          )}
        </ul>
      )}
      {state.written_at && (
        <div className="ml-7 mt-3 space-y-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded bg-background/60 px-2 py-1"
              title={state.path}
            >
              {state.path}
            </code>
            <button
              onClick={copy}
              title="Copy the file's path"
              className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 hover:bg-accent hover:text-foreground"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p>
            Written {ago(state.written_at)}. Once, in Rekordbox: Preferences →
            Advanced → Database → rekordbox xml, set{" "}
            <span className="text-foreground">Imported Library</span> to this
            file, and turn on{" "}
            <span className="text-foreground">rekordbox xml</span> in
            Preferences → View → Layout. The playlists then show under rekordbox
            xml in the sidebar (refresh it after an update): drag one onto
            Playlists to import it.
          </p>
        </div>
      )}
      {error && <p className="ml-7 mt-2 text-xs text-red-300">{error}</p>}
    </div>
  );
}
