// Link a set's tracklist row to the exact track it is: search the catalogue and
// pick one (an unidentified ID can be named this way too). The link is shared
// with other testers along with the tracklist.
import { useEffect, useState } from "react";
import { Link2Off, Loader2, X } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { Button } from "@/components/ui/button";
import { catalogue, type CatalogueTrack } from "@/features/catalogue/api";
import type { RowLink } from "@/features/sets/api";

export function LinkTrack({
  line,
  query,
  linked,
  onPick,
  onUnlink,
  onClose,
}: {
  /** The row as the tracklist has it. */
  line: string;
  /** What to search for first. */
  query: string;
  linked?: RowLink;
  onPick: (track: CatalogueTrack) => Promise<void>;
  onUnlink: () => Promise<void>;
  onClose: () => void;
}) {
  const [q, setQ] = useState(query);
  const [results, setResults] = useState<CatalogueTrack[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const text = q.trim();
    if (!text) return setResults(null);
    let stale = false;
    const t = window.setTimeout(() => {
      setError(null);
      catalogue
        .search(text)
        .then((r) => !stale && setResults(r))
        .catch(
          (e) => !stale && setError(e instanceof Error ? e.message : String(e)),
        );
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(t);
    };
  }, [q]);

  async function run(work: () => Promise<void>) {
    setSaving(true);
    setError(null);
    try {
      await work();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  return (
    <Dialog
      onClose={onClose}
      className="flex h-[min(36rem,100%)] max-w-xl flex-col overflow-hidden"
    >
      <div className="flex items-start justify-between gap-4 p-6 pb-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">Link to a track</h2>
          <p className="truncate text-sm text-muted-foreground" title={line}>
            {line}
          </p>
        </div>
        <button
          onClick={onClose}
          title="Close"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="flex flex-col gap-2 px-6 pb-3">
        <SearchInput value={q} onChange={setQ} placeholder="Artist and title" />
        <p className="text-xs text-muted-foreground">
          Pick the exact track. Other testers see the link when they open this
          set (your name isn&rsquo;t shown).
        </p>
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-auto px-4 pb-2">
        {results === null && q.trim() && !error && (
          <li className="flex justify-center py-6 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </li>
        )}
        {results?.length === 0 && (
          <li className="py-6 text-center text-sm text-muted-foreground">
            Nothing found. Try fewer words.
          </li>
        )}
        {results?.map((t) => {
          const on = linked?.uri === t.uri;
          return (
            <li key={t.uri}>
              <button
                disabled={saving}
                onClick={() => run(() => onPick(t))}
                className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60 disabled:opacity-60 aria-[current=true]:bg-accent"
                aria-current={on}
              >
                {t.image ? (
                  <img
                    src={t.image}
                    alt=""
                    className="h-9 w-9 shrink-0 rounded object-cover"
                  />
                ) : (
                  <span className="h-9 w-9 shrink-0 rounded bg-muted" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{t.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {t.artist}
                    {t.album ? ` · ${t.album}` : ""}
                    {t.release_date ? ` · ${t.release_date.slice(0, 4)}` : ""}
                  </span>
                </span>
                {on && (
                  <span className="shrink-0 text-xs text-sky-300">Linked</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {(error || linked) && (
        <div className="flex items-center justify-between gap-3 border-t border-border/60 px-6 py-3">
          <span className="min-w-0 truncate text-xs text-destructive">
            {error}
          </span>
          {linked && (
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => run(onUnlink)}
            >
              <Link2Off className="h-3.5 w-3.5" />
              Unlink
            </Button>
          )}
        </div>
      )}
    </Dialog>
  );
}
