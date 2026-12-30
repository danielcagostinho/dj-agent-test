// The user's crates on the Sets page: the bar that picks which sets the list
// shows, and the picker on a set's page that files it into crates.
import {
  Check,
  Disc3,
  FolderPlus,
  Pencil,
  Plus,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { rekordboxApi } from "@/features/rekordbox/api";
import type { Crate, SavedSet } from "@/features/sets/api";
import type { GroupBy, SortBy } from "@/features/sets/setGroups";
import { cn } from "@/lib/utils";
import { useClickOutside } from "@/lib/useClickOutside";

/** "all", "favourites", or a crate's id. */
export type CrateView = string;
export const ALL = "all";
export const FAVOURITES = "favourites";

function NameInput({
  initial = "",
  placeholder,
  onDone,
  onCancel,
}: {
  initial?: string;
  placeholder: string;
  onDone: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onDone(name.trim());
    else onCancel();
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-1">
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={() => (name.trim() ? onDone(name.trim()) : onCancel())}
        placeholder={placeholder}
        maxLength={60}
        className="h-6 w-28 rounded border border-border bg-background px-1.5 text-xs outline-none focus:border-primary"
      />
    </form>
  );
}

const chip =
  "flex h-6 items-center gap-1 rounded-full border px-2 text-xs transition-colors";

export function CrateBar({
  crates,
  sets,
  view,
  onView,
  onCreate,
  onRename,
  onRemove,
}: {
  crates: Crate[];
  sets: SavedSet[];
  view: CrateView;
  onView: (v: CrateView) => void;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const count = (id: string) =>
    sets.filter((s) => s.crates?.includes(id)).length;
  const favourites = sets.filter((s) => s.favorite).length;
  const pick = (v: CrateView) => (
    <button
      key={v}
      onClick={() => {
        onView(v);
        setConfirming(null);
      }}
      className={cn(
        chip,
        view === v
          ? "border-primary/60 bg-primary/15 text-foreground"
          : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {v === ALL ? (
        `All ${sets.length}`
      ) : v === FAVOURITES ? (
        <>
          <Star className="h-3 w-3" /> {favourites}
        </>
      ) : (
        <>
          {crates.find((c) => c.id === v)?.name}
          <span className="text-muted-foreground">{count(v)}</span>
        </>
      )}
    </button>
  );
  const active = crates.find((c) => c.id === view);
  return (
    <div className="mb-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {pick(ALL)}
        {favourites > 0 && pick(FAVOURITES)}
        {crates.map((c) =>
          renaming === c.id ? (
            <NameInput
              key={c.id}
              initial={c.name}
              placeholder="Crate name"
              onDone={(name) => {
                onRename(c.id, name);
                setRenaming(null);
              }}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            pick(c.id)
          ),
        )}
        {adding ? (
          <NameInput
            placeholder="New crate"
            onDone={(name) => {
              onCreate(name);
              setAdding(false);
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          <button
            onClick={() => setAdding(true)}
            title="Make a crate: your own collection of sets (Peak time, Warm-up…)"
            className={cn(
              chip,
              "border-dashed border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <Plus className="h-3 w-3" /> Crate
          </button>
        )}
      </div>
      {active && renaming !== active.id && (
        <div className="flex items-center gap-1 px-1 text-[11px] text-muted-foreground">
          {confirming === active.id ? (
            <>
              Delete “{active.name}”? Its sets stay saved.
              <button
                onClick={() => {
                  onRemove(active.id);
                  setConfirming(null);
                }}
                className="rounded bg-red-600 px-1.5 py-0.5 font-medium text-white hover:bg-red-600/90"
              >
                Delete
              </button>
              <button
                onClick={() => setConfirming(null)}
                className="rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => setRenaming(active.id)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
              >
                <Pencil className="h-3 w-3" /> Rename
              </button>
              <CrateToRekordbox crateId={active.id} />
              <button
                onClick={() => setConfirming(active.id)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
              >
                <Trash2 className="h-3 w-3" /> Delete crate
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Send the crate to Rekordbox as one playlist: its sets' tracks you have,
 *  each once (Settings → Rekordbox sets up the import). */
function CrateToRekordbox({ crateId }: { crateId: string }) {
  const [sent, setSent] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    setNote(null);
    rekordboxApi
      .status()
      .then((s) => setSent(!!s.import.crates?.includes(crateId)))
      .catch(() => {});
  }, [crateId]);
  async function toggle() {
    try {
      const r = await rekordboxApi.sendCrate(crateId, !sent);
      const on = !!r.crates?.includes(crateId);
      setSent(on);
      setNote(
        on
          ? "Sent: refresh rekordbox xml in Rekordbox to see the playlist."
          : "No longer sent (a playlist already imported stays).",
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <>
      <button
        onClick={() => void toggle()}
        title={
          sent
            ? "Stop sending this crate to Rekordbox"
            : "A Rekordbox playlist of every track you have in this crate's sets"
        }
        className={cn(
          "flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground",
          sent && "text-emerald-300",
        )}
      >
        <Disc3 className="h-3 w-3" />
        {sent ? "In Rekordbox" : "Send to Rekordbox"}
      </button>
      {note && <span className="px-1">{note}</span>}
    </>
  );
}

const GROUPS: [GroupBy, string][] = [
  ["none", "No groups"],
  ["event", "Event"],
  ["artist", "Artist"],
  ["year", "Year"],
];
const SORTS: [SortBy, string][] = [
  ["added", "Recently added"],
  ["played", "Recently played"],
  ["title", "Title"],
];

export function ListOptions({
  group,
  sort,
  onGroup,
  onSort,
}: {
  group: GroupBy;
  sort: SortBy;
  onGroup: (g: GroupBy) => void;
  onSort: (s: SortBy) => void;
}) {
  const select =
    "h-6 rounded border border-border bg-background px-1 text-xs text-foreground outline-none focus:border-primary";
  return (
    <div className="mb-2 flex items-center gap-2 px-1 text-xs text-muted-foreground">
      <label className="flex items-center gap-1">
        Group
        <select
          value={group}
          onChange={(e) => onGroup(e.target.value as GroupBy)}
          className={select}
        >
          {GROUPS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1">
        Sort
        <select
          value={sort}
          onChange={(e) => onSort(e.target.value as SortBy)}
          className={select}
        >
          {SORTS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/** On a set's page: which crates it's in, ticked on and off. */
export function CratePicker({
  set,
  crates,
  onSet,
  onCreate,
}: {
  set: SavedSet;
  crates: Crate[];
  onSet: (crateIds: string[]) => void;
  onCreate: (name: string) => Promise<Crate | null>;
}) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const mine = set.crates ?? [];
  useClickOutside(box, () => setOpen(false), open);
  const names = crates.filter((c) => mine.includes(c.id)).map((c) => c.name);
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title={
          names.length ? `In: ${names.join(", ")}` : "Put this set in a crate"
        }
        className="flex h-8 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <FolderPlus className="h-4 w-4" />
        {names.length === 0
          ? "Crate"
          : names.length === 1
            ? names[0]
            : `${names.length} crates`}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-popover mt-1 w-56 rounded-lg border border-border bg-card p-1 shadow-xl shadow-black/40">
          {crates.length === 0 && !adding && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              No crates yet. Make one for a kind of set: Peak time, Warm-up, To
              learn…
            </p>
          )}
          {crates.map((c) => {
            const on = mine.includes(c.id);
            return (
              <button
                key={c.id}
                onClick={() =>
                  onSet(on ? mine.filter((x) => x !== c.id) : [...mine, c.id])
                }
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
              >
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                    on
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border",
                  )}
                >
                  {on && <Check className="h-3 w-3" />}
                </span>
                <span className="truncate">{c.name}</span>
              </button>
            );
          })}
          <div className="mt-1 border-t border-border/60 px-1 pt-1">
            {adding ? (
              <div className="flex items-center gap-1 py-1">
                <NameInput
                  placeholder="New crate"
                  onDone={(name) => {
                    setAdding(false);
                    void onCreate(name).then(
                      (c) =>
                        c && onSet([...mine.filter((x) => x !== c.id), c.id]),
                    );
                  }}
                  onCancel={() => setAdding(false)}
                />
                <button
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setAdding(false)}
                  aria-label="Cancel"
                  className="rounded p-1 text-muted-foreground hover:bg-accent"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => setAdding(true)}
                className="flex w-full items-center gap-2 rounded px-1 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Plus className="h-3.5 w-3.5" /> New crate
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
