// "Keeping Rekordbox in sync": the round trip, step by step, each with whether
// it's done and its button. The app can't look inside Rekordbox: it learns what
// Rekordbox has from an export the user makes, and hands tracks over as
// playlists Rekordbox imports from the app's own file.
import { Check, Copy, Loader2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { type RekordboxStatus, rekordboxApi } from "@/features/rekordbox/api";
import { baseName } from "@/lib/files";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";

function Step({
  n,
  title,
  done,
  attention,
  children,
}: {
  n: number;
  title: string;
  done?: boolean;
  /** Needs doing now (e.g. export again after importing). */
  attention?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span
        className={cn(
          "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
          done
            ? "bg-emerald-500/15 text-emerald-300"
            : attention
              ? "bg-amber-500/15 text-amber-300"
              : "bg-muted text-muted-foreground",
        )}
      >
        {done ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 pb-5">
        <div className="font-medium text-foreground">{title}</div>
        <div className="mt-1 space-y-2 text-sm text-muted-foreground">
          {children}
        </div>
      </div>
    </li>
  );
}

const em = (s: string) => <span className="text-foreground">{s}</span>;

export function RekordboxGuide({
  onClose,
  onChange,
}: {
  onClose: () => void;
  /** Something changed (export chosen, file written): refresh what shows it. */
  onChange?: () => void;
}) {
  const [status, setStatus] = useState<RekordboxStatus | null>(null);
  const [busy, setBusy] = useState<"choose" | "send" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    () =>
      rekordboxApi
        .status()
        .then(setStatus)
        .catch(() => {}),
    [],
  );
  useEffect(() => void load(), [load]);

  async function run(kind: "choose" | "send", f: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await f();
      await load();
      onChange?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }
  const choose = () =>
    run("choose", async () => {
      const path = await rekordboxApi.pick();
      if (path) await rekordboxApi.setExport(path);
    });
  const send = () =>
    run("send", async () => {
      const r = await rekordboxApi.writeImport();
      setSent(
        r.playlists?.find((p) => p.name === "Not in Rekordbox")?.tracks ?? 0,
      );
    });
  function copy(path: string) {
    void navigator.clipboard.writeText(path).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  const chosen = !!status?.path && !status.error;
  const exportedAt = status?.exported_at ?? null;
  const writtenAt = status?.import.written_at ?? null;
  // Playlists written since the last export: once imported in Rekordbox, an
  // export is what tells the app they're there.
  const exportAgain = !!(
    chosen &&
    exportedAt &&
    writtenAt &&
    writtenAt > exportedAt
  );

  return (
    <Dialog
      onClose={onClose}
      className="max-h-[85vh] max-w-2xl overflow-auto p-6"
    >
      <h2 className="text-lg font-semibold tracking-tight">
        Keeping Rekordbox in sync
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        The app can’t look inside Rekordbox. It learns what Rekordbox has from
        an export you make, and hands new tracks over as playlists that
        Rekordbox imports. It only ever writes its own file: Rekordbox’s library
        is never changed.
      </p>

      <ol className="mt-6">
        <Step n={1} title="Export your collection from Rekordbox" done={chosen}>
          <p>
            In Rekordbox: {em("File → Export Collection in xml format")}. Save
            it somewhere you’ll reuse, like Music/rekordbox.xml: you’ll export
            to the same file again later.
          </p>
          {chosen && exportedAt && <p>Last export: {ago(exportedAt)}.</p>}
        </Step>

        <Step n={2} title="Choose that export here" done={chosen}>
          <p>
            The Library then marks every track: in Rekordbox, moved since, or{" "}
            {em("Not in Rekordbox")}.
          </p>
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void choose()}
            >
              {busy === "choose" && (
                <Loader2 className="h-4 w-4 animate-spin" />
              )}
              {status?.path ? "Change…" : "Choose the export…"}
            </Button>
            {status?.path && (
              <span className="truncate text-xs" title={status.path}>
                {baseName(status.path)}
                {status.error
                  ? " · couldn’t read it: export again"
                  : ` · ${(status.tracks ?? 0).toLocaleString()} tracks`}
              </span>
            )}
          </div>
        </Step>

        <Step n={3} title="Point Rekordbox at the app’s playlists (once)">
          <p>
            In Rekordbox:{" "}
            {em("Preferences → Advanced → Database → rekordbox xml")}, set{" "}
            {em("Imported Library")} to the file below. Then turn on{" "}
            {em("rekordbox xml")} in {em("Preferences → View → Layout")}. It
            shows in Rekordbox’s sidebar from then on.
          </p>
          {status && (
            <div className="flex items-center gap-2">
              <code
                className="min-w-0 flex-1 truncate rounded bg-background/60 px-2 py-1 text-xs"
                title={status.import.path}
              >
                {status.import.path}
              </code>
              <button
                onClick={() => copy(status.import.path)}
                className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-xs hover:bg-accent hover:text-foreground"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          )}
          {!writtenAt && (
            <p className="text-xs">
              The file appears once the app first writes it (the next step).
            </p>
          )}
        </Step>

        <Step
          n={4}
          title="Send what’s missing, then import it"
          done={chosen && !!writtenAt}
        >
          <p>
            Write the {em("Not in Rekordbox")} playlist (also in Library → Not
            in Rekordbox → Send to Rekordbox). In Rekordbox, refresh{" "}
            {em("rekordbox xml")} and drag the playlist onto {em("Playlists")}:
            the tracks join your collection.
          </p>
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null || !chosen}
              title={chosen ? undefined : "Choose an export first (step 2)"}
              onClick={() => void send()}
            >
              {busy === "send" && <Loader2 className="h-4 w-4 animate-spin" />}
              Send to Rekordbox
            </Button>
            {sent !== null ? (
              <span className="text-xs">
                Written: {sent} {sent === 1 ? "track" : "tracks"}.
              </span>
            ) : (
              writtenAt && (
                <span className="text-xs">Last written {ago(writtenAt)}.</span>
              )
            )}
          </div>
        </Step>

        <Step
          n={5}
          title="Export again, to the same file"
          attention={exportAgain}
        >
          <p>
            After importing, export the collection again over the same file. The
            app notices by itself, and the imported tracks stop showing as Not
            in Rekordbox. Do the same whenever you add tracks in Rekordbox: the
            app is only as current as your last export.
          </p>
          {exportAgain && (
            <p className="text-amber-300">
              Playlists were written after your last export: once you’ve
              imported them, export again.
            </p>
          )}
        </Step>
      </ol>

      <div className="rounded-lg border border-border bg-card/60 p-4 text-sm text-muted-foreground">
        <div className="font-medium text-foreground">Sets</div>
        <p className="mt-1">
          A set’s tracklist ⋯ menu → {em("Send to Rekordbox")} adds a playlist
          of the set’s tracks you own, in order, to the same file. It doesn’t
          need the export.
        </p>
      </div>

      {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
      <div className="mt-5 flex justify-end">
        <Button size="sm" onClick={onClose}>
          Done
        </Button>
      </div>
    </Dialog>
  );
}
