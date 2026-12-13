import { Disc3, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { type StagingDetails, type StagingMatch, stagingApi } from "@/features/staging/api";
import { cn } from "@/lib/utils";

/** What Approve will write: the details, plus the Deezer match if any. */
export interface StagingForm extends StagingDetails {
  meta?: StagingMatch | null;
}

function willSaveAs(f: StagingDetails, ext: string) {
  const v = f.version.trim() ? ` (${f.version.trim()})` : "";
  return `${f.artist.trim()} - ${f.title.trim()}${v}.${ext}`;
}

/** A download's details, checked and edited before Approve (the full app's
 *  Staging editor): fields pre-filled from its tags or name, and its Deezer
 *  match (cover, album, year, label, genre) to copy from. */
export function StagingEditor({
  name,
  ext,
  form,
  onChange,
}: {
  name: string;
  ext: string;
  form: StagingForm;
  onChange: (f: StagingForm) => void;
}) {
  const [loading, setLoading] = useState(false);
  const meta = form.meta;

  async function rematch(f: StagingForm = form) {
    setLoading(true);
    try {
      const m = await stagingApi.match(f);
      // Fill an empty genre from the match; never overwrite what's typed.
      onChange({
        ...f,
        meta: m,
        genre: f.genre || m.genres[0] || "",
      });
    } catch {
      onChange({ ...f, meta: null });
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (meta === undefined) void rematch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set =
    (k: keyof StagingDetails) => (e: React.ChangeEvent<HTMLInputElement>) =>
      onChange({ ...form, [k]: e.target.value });
  const t = meta?.match;
  const differs =
    t &&
    (t.artist !== form.artist ||
      t.title !== form.title ||
      (t.version ?? "") !== form.version);

  return (
    <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
      <div className="flex items-center justify-between gap-2">
        <div className="truncate text-xs text-muted-foreground">
          File: <span className="text-foreground">{name}</span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-2 text-xs text-muted-foreground"
          disabled={loading}
          onClick={() => void rematch()}
          title="Look it up on Deezer again with the details below"
        >
          <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          {meta ? "Re-match" : "Match"}
        </Button>
      </div>

      <div className="flex gap-3 rounded-md border border-border/60 bg-background/50 p-2">
        {loading && !t ? (
          <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Looking up on
            Deezer…
          </div>
        ) : !t ? (
          <div className="py-2 text-xs text-muted-foreground">
            No match found. Fix the artist or title below, then Re-match.
          </div>
        ) : (
          <>
            {t.image ? (
              <img
                src={t.image}
                alt=""
                className="h-16 w-16 shrink-0 rounded object-cover"
              />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
                <Disc3 className="h-6 w-6" />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Deezer match
                {meta?.kind === "original" ? " · original only" : ""}
              </div>
              <div className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-0.5 text-xs">
                <span className="text-muted-foreground">Artist</span>
                <span className="truncate">{t.artist || "–"}</span>
                <span className="text-muted-foreground">Title</span>
                <span className="truncate">
                  {t.title}
                  {t.version ? ` (${t.version})` : ""}
                </span>
                <span className="text-muted-foreground">Album</span>
                <span className="truncate">{t.album || "–"}</span>
                <span className="text-muted-foreground">Year</span>
                <span>{meta?.year || "–"}</span>
                <span className="text-muted-foreground">Label</span>
                <span className="truncate">{meta?.label || "–"}</span>
              </div>
              {(meta?.genres.length ?? 0) > 0 && (
                <div className="flex flex-wrap gap-1">
                  {meta!.genres.slice(0, 6).map((g) => (
                    <span
                      key={g}
                      className="rounded-full border border-border bg-card/60 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}
              {differs && (
                <button
                  type="button"
                  className="truncate text-left text-[11px] text-primary hover:underline"
                  onClick={() =>
                    onChange({
                      ...form,
                      artist: t.artist,
                      title: t.title,
                      // Only the original found: keep this file's own version.
                      version:
                        meta?.kind === "original"
                          ? form.version
                          : (t.version ?? ""),
                    })
                  }
                >
                  Use “{t.artist} – {t.title}
                  {t.version && meta?.kind !== "original"
                    ? ` (${t.version})`
                    : ""}
                  ”
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(["artist", "title", "version", "genre"] as const).map((k) => (
          <label key={k} className="space-y-1">
            <span className="text-xs capitalize text-muted-foreground">
              {k}
            </span>
            <Input
              value={form[k]}
              placeholder={k === "version" || k === "genre" ? "(optional)" : ""}
              onChange={set(k)}
            />
          </label>
        ))}
      </div>
      <div className="truncate text-xs">
        <span className="text-muted-foreground">Will save as </span>
        <span className="font-medium text-primary">
          {willSaveAs(form, ext)}
        </span>
      </div>
    </div>
  );
}
