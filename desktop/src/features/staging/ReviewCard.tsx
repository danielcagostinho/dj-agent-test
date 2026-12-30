// Reviewing one file before it goes into the library: listen, its quality,
// the name and tags it'll get (editable), and Add to library. Shared by the
// Downloads panel (Staging files) and Import (files from another folder).
import { ChevronDown, Loader2, Pause, Play } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type QualityReport, qualityApi } from "@/features/library/api";
import { QualityBadge, QualityDialog } from "@/features/library/Quality";
import { usePlayer } from "@/features/player/PlayerProvider";
import {
  type StagingForm,
  StagingEditor,
} from "@/features/staging/StagingEditor";
import { baseName, extOf, trackFileName } from "@/lib/files";
import {
  type ShorterCut,
  ShorterCutsNote,
  useShorterCuts,
} from "@/features/staging/replace";
import { cn } from "@/lib/utils";

export function ReviewCard({
  path,
  form,
  onFormChange,
  onApprove,
  busy = false,
  error,
  secondary,
  approveTitle = "Tag it, rename it and add it to your library",
  offerReplace = false,
}: {
  path: string;
  /** The details it'll be saved with (null while they're being read). */
  form: StagingForm | null;
  onFormChange: (f: StagingForm) => void;
  /** `replace`: library files to move to the Trash once it's in (the user
   *  chose Replace over Keep both); empty for a plain add. */
  onApprove: (replace: ShorterCut[]) => void;
  /** Being added (here, or by Approve all). */
  busy?: boolean;
  error?: string | null;
  /** Beside Check details: Remove, Skip… */
  secondary?: ReactNode;
  approveTitle?: string;
  /** An extended cut of a track the library has shorter: offer Replace. */
  offerReplace?: boolean;
}) {
  const shorter = useShorterCuts(offerReplace ? form : null);
  const ext = extOf(path);
  const { current, isPlaying, play, toggle } = usePlayer();
  const playing = current?.path === path;
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState<QualityReport | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void qualityApi.one(path).then(
      (q) => setReport(q.report),
      () => undefined,
    );
  }, [path]);

  function listen() {
    if (playing) return toggle();
    play({
      artist: form?.artist ?? "",
      title: form?.title ?? baseName(path),
      version: form?.version ?? "",
      format: ext,
      size_mb: null,
      folder: "",
      file: baseName(path),
      path,
    });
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
          onChange={onFormChange}
        />
      )}
      {error && <p className="text-xs text-red-300">{error}</p>}
      <ShorterCutsNote files={shorter} />
      {/* Wraps in a narrow panel (Downloads): the add buttons stay together, on the right. */}
      <div className="flex flex-wrap items-center gap-1">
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
        {secondary}
        {shorter.length > 0 ? (
          <div className="ml-auto flex gap-1">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onApprove([])}
              disabled={!form || busy}
              title="Add it and keep the shorter cut too"
            >
              Keep both
            </Button>
            <Button
              size="sm"
              onClick={() => onApprove(shorter)}
              disabled={!form || busy}
              title="Add it, then move the shorter cut to the Trash (it can be put back)"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Replace
              original
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => onApprove([])}
            disabled={!form || busy}
            title={approveTitle}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Add to
            library
          </Button>
        )}
      </div>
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
