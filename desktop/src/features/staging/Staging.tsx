import {
  AudioWaveform,
  Check,
  Copy,
  Inbox,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ArrivedNote, NewTag, useArrived } from "@/components/ArrivedNote";
import { FolderNotSet } from "@/components/FolderNotSet";
import { usePlayer } from "@/features/player/PlayerProvider";
import { QualityBadge, QualityDialog } from "@/features/library/Quality";
import { useQuality } from "@/features/library/useQuality";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ListSkeleton } from "@/components/ui/skeleton";
import { stagingApi } from "@/features/staging/api";
import { type LibraryRow, type StagingRow, api } from "@/lib/api";
import {
  StagingEditor,
  type StagingForm,
} from "@/features/staging/StagingEditor";
import { useFolderChanges } from "@/lib/useFolderChanges";
import { cn } from "@/lib/utils";
import { approveStaged } from "@/features/staging/approve";
import { ago } from "@/lib/time";
import {
  type ShorterCut,
  ShorterCutsNote,
  replacedNote,
  trashShorterCuts,
  useShorterCuts,
} from "@/features/staging/replace";
import { tagClass } from "@/components/ui/tag";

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
  const quality = useQuality();
  // Remove a download (e.g. poor quality): to the Trash, after confirming.
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeNote, setRemoveNote] = useState<string | null>(null);
  // Edit (check and fix the details) and Approve (tag, rename, quality-check
  // and move into the library): the full app's Staging.
  const [editing, setEditing] = useState<string | null>(null);
  const [forms, setForms] = useState<Record<string, StagingForm>>({});
  const [approving, setApproving] = useState<string | null>(null);
  // A group of copies: keep one (approve it), the others to the Trash.
  async function keepOnly(
    r: StagingRow,
    group: StagingRow[],
    replace: ShorterCut[] = [],
  ) {
    const added = await approve(r, replace);
    if (added === false) return; // turned down (e.g. quality): nothing is removed
    const gone: string[] = [];
    for (const other of group) {
      if (
        other.path !== r.path &&
        (await window.djAgent?.trashStagingFile?.(other.path))
      )
        gone.push(other.path);
    }
    setRows((cur) => cur.filter((x) => !gone.includes(x.path)));
    setRemoveNote(
      `Added ${r.name} to your library; moved ${gone.length} other ${gone.length === 1 ? "copy" : "copies"} to the Trash.` +
        (added ? ` ${added}` : ""),
    );
  }
  const setForm = (path: string, f: StagingForm) =>
    setForms((cur) => ({ ...cur, [path]: f }));
  async function formFor(r: StagingRow): Promise<StagingForm> {
    if (forms[r.path]) return forms[r.path];
    const f = await stagingApi.suggestion(r.path);
    setForm(r.path, f);
    return f;
  }
  async function toggleEdit(r: StagingRow) {
    if (editing === r.path) return setEditing(null);
    await formFor(r);
    setEditing(r.path);
  }
  async function approve(
    r: StagingRow,
    replace: ShorterCut[] = [],
  ): Promise<string | false> {
    setApproving(r.path);
    setRemoveNote(null);
    try {
      const submitted = await formFor(r);
      const res = await approveStaged(r.path, submitted);
      setRows((cur) => cur.filter((x) => x.path !== r.path));
      setEditing((cur) => (cur === r.path ? null : cur));
      // In the library: the shorter cut it replaces goes to the Trash.
      const replaced = replace.length
        ? replacedNote(replace, await trashShorterCuts(replace, submitted))
        : "";
      setRemoveNote(
        `Added to your library: ${res.name}` +
          (replaced ? `. ${replaced}` : ""),
      );
      return replaced;
    } catch (e) {
      setRemoveNote(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setApproving(null);
    }
  }
  async function remove(r: StagingRow) {
    setRemoving(null);
    const ok = await window.djAgent?.trashStagingFile?.(r.path);
    if (ok) {
      setRows((cur) => cur.filter((x) => x.path !== r.path));
      setRemoveNote(`Moved “${r.name}” to the Trash.`);
    } else {
      setRemoveNote(`Couldn’t remove “${r.name}”.`);
    }
  }
  const [checking, setChecking] = useState<StagingRow | null>(null);

  const renderRow = (r: StagingRow, group?: StagingRow[]) => {
    const active = current?.path === r.path;
    const activePlaying = active && isPlaying;
    return (
      <div
        key={r.path}
        className={cn(
          group
            ? "border-t border-border/40 py-3 first:border-t-0"
            : "rounded-lg border border-border/60 bg-card/40 px-4 py-3",
        )}
      >
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            size="icon"
            title={activePlaying ? "Pause" : "Play"}
            onClick={() =>
              active ? toggle() : play(toPlayerRow(r), sorted.map(toPlayerRow))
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
              {group && r.dup_best && (
                <span
                  title="The best copy: genuine lossless first, then the biggest"
                  className={tagClass("emerald", "ml-2")}
                >
                  Best
                </span>
              )}
              {r.in_library && (
                <span
                  title="Your library already has this song (same version)"
                  className={tagClass("amber", "ml-2")}
                >
                  In library
                </span>
              )}
              {r.soulseek_at && (
                <span
                  title={`Downloaded from Soulseek ${new Date(r.soulseek_at * 1000).toLocaleString()}`}
                  className={tagClass("sky", "ml-2")}
                >
                  Soulseek · {ago(r.soulseek_at)}
                </span>
              )}
            </div>
            <div className="truncate text-xs text-muted-foreground">
              {[r.format.toUpperCase(), r.size_mb ? `${r.size_mb} MB` : null]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
          {quality.reports[r.path] ? (
            <QualityBadge
              report={quality.reports[r.path]}
              onClick={() => setChecking(r)}
            />
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setChecking(r)}
              title="Check this download's real quality (spectrogram)"
            >
              <AudioWaveform className="h-4 w-4" /> Quality
            </Button>
          )}
          {removing !== r.path && (
            <>
              <Button
                size="sm"
                variant={editing === r.path ? "outline" : "default"}
                disabled={approving === r.path}
                onClick={() => void toggleEdit(r)}
                title="Check its details, then add it to your library"
              >
                {approving === r.path ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                {group ? "Keep this one" : "Approve"}
              </Button>
            </>
          )}
          {removing === r.path ? (
            <span className="flex shrink-0 items-center gap-1">
              <span className="mr-1 text-xs text-muted-foreground">
                Move to Trash?
              </span>
              <Button
                size="sm"
                className="bg-red-600 text-white hover:bg-red-600/90"
                onClick={() => void remove(r)}
              >
                Move to Trash
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRemoving(null)}
              >
                Cancel
              </Button>
            </span>
          ) : (
            window.djAgent?.trashStagingFile && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRemoving(r.path)}
                title="Remove this download (moves it to the Trash, so it can be put back)"
                aria-label="Remove"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            )
          )}
        </div>
        {editing === r.path && forms[r.path] && (
          <>
            <StagingEditor
              name={r.name}
              ext={r.format.toLowerCase()}
              form={forms[r.path]}
              onChange={(f) => setForm(r.path, f)}
            />
            <ApproveBar
              form={forms[r.path]}
              group={group}
              busy={approving === r.path}
              onCancel={() => setEditing(null)}
              onApprove={(replace) =>
                void (group ? keepOnly(r, group, replace) : approve(r, replace))
              }
            />
          </>
        )}
      </div>
    );
  };

  // Copies of the same song, as one card each (best first); the rest as rows.
  type Item = { row: StagingRow } | { group: StagingRow[] };
  const items: Item[] = [];
  const shownGroups = new Set<number>();
  for (const r of sorted) {
    if (r.dup_group == null) {
      items.push({ row: r });
    } else if (!shownGroups.has(r.dup_group)) {
      shownGroups.add(r.dup_group);
      const g = sorted
        .filter((x) => x.dup_group === r.dup_group)
        .sort(
          (x, y) =>
            Number(y.dup_best) - Number(x.dup_best) ||
            (y.size_mb ?? 0) - (x.size_mb ?? 0),
        );
      items.push({ group: g });
    }
  }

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
          {removeNote && (
            <p className="mt-1 text-xs text-sky-300">{removeNote}</p>
          )}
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
          items.map((it) =>
            "row" in it ? (
              renderRow(it.row)
            ) : (
              <div
                key={`group-${it.group[0].path}`}
                className="rounded-lg border border-sky-500/30 bg-sky-500/[0.04] px-4 py-2"
              >
                <div className="flex items-center gap-2 pt-1 text-xs text-sky-300">
                  <Copy className="h-3.5 w-3.5" />
                  {it.group.length} copies of the same song: keep the one you
                  want
                </div>
                {it.group.map((r) => renderRow(r, it.group))}
              </div>
            ),
          )}
      </div>
      {checking && (
        <QualityDialog
          path={checking.path}
          name={checking.name}
          onClose={() => setChecking(null)}
          onChecked={(rep) => quality.remember(checking.path, rep)}
        />
      )}
    </div>
  );
}

/** "just now", "5 min ago", "2h ago", "3d ago". */

/** Under the details: what Approve does, Cancel, and Approve, or, for an
 *  extended cut of a track the library has shorter, Keep both / Replace. */
function ApproveBar({
  form,
  group,
  busy,
  onCancel,
  onApprove,
}: {
  form: StagingForm;
  group?: StagingRow[];
  busy: boolean;
  onCancel: () => void;
  onApprove: (replace: ShorterCut[]) => void;
}) {
  const shorter = useShorterCuts(form);
  const disabled = busy || !form.artist.trim() || !form.title.trim();
  const label = group ? "Keep this one" : "Approve";
  const icon = busy ? (
    <Loader2 className="h-4 w-4 animate-spin" />
  ) : (
    <Check className="h-4 w-4" />
  );
  return (
    <div className="mt-3 space-y-2">
      <ShorterCutsNote files={shorter} />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {group
            ? `Adds this copy to your library (tags written, renamed) and moves the other ${
                group.length - 1 === 1 ? "copy" : `${group.length - 1} copies`
              } to the Trash.`
            : "Writes these details into the file, renames it and moves it into your library, after a quality check."}
        </span>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {shorter.length > 0 ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onApprove([])}
              title="Add it and keep the shorter cut too"
            >
              {label}, keep both
            </Button>
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => onApprove(shorter)}
              title="Add it, then move the shorter cut to the Trash (it can be put back)"
            >
              {icon} {label}, replace original
            </Button>
          </>
        ) : (
          <Button size="sm" disabled={disabled} onClick={() => onApprove([])}>
            {icon} {label}
          </Button>
        )}
      </div>
    </div>
  );
}
