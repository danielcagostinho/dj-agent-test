import {
  Loader2,
  Play,
  Plus,
  Radio,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { clock } from "@/lib/clock";
import { SETS_CHANGED, useSetPlayer } from "@/features/sets/SetPlayer";
import { ForYouView } from "@/features/sets/ForYou";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { ListSkeleton } from "@/components/ui/skeleton";
import {
  ALL,
  CrateBar,
  type CrateView,
  FAVOURITES,
  ListOptions,
} from "@/features/sets/SetCrates";
import {
  GROUP_BYS,
  type GroupBy,
  SORT_BYS,
  type SortBy,
  groupSets,
  inProgress,
  sortSets,
} from "@/features/sets/setGroups";
import {
  type Crate,
  type SavedSet,
  type YouTubeResult,
  setsApi,
} from "@/features/sets/api";
import { OPEN_SET, takePendingSet } from "@/features/sets/openSet";
import { cn } from "@/lib/utils";
import { PLATFORM, SetDetail } from "@/features/sets/SetDetail";
import { useStoredState } from "@/lib/useStoredState";

const FOR_YOU = "for-you"; // the For you page, in place of a set
const PREVIEW = "preview"; // a suggestion opened without saving it

/** YouTube and SoundCloud sets, and Apple Music mix albums, the user keeps to
 *  listen back to. */
export function SetsView() {
  const [sets, setSets] = useState<SavedSet[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // The set last open here, for coming back to the page (the player forgets
  // its set when a library track plays).
  const [lastSet, setLastSet] = useStoredState<string>("sets.last", "");
  const [link, setLink] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A set asked for from elsewhere (a track's "Seen in sets"): select it, and
  // play from that moment.
  useEffect(() => {
    const take = () => {
      const want = takePendingSet();
      if (!want) return;
      setSelected(want.id);
      const set = sets?.find((x) => x.id === want.id);
      if (set && want.at !== null) {
        if (player.current?.id !== set.id) player.load(set, { play: true });
        window.setTimeout(
          () => player.seek(want.at!),
          player.current?.id === set.id ? 0 : 1500,
        );
      }
    };
    if (sets) take();
    window.addEventListener(OPEN_SET, take);
    return () => window.removeEventListener(OPEN_SET, take);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets]);

  const [crates, setCrates] = useState<Crate[]>([]);
  useEffect(() => {
    const reload = () =>
      void setsApi
        .withCrates()
        .then((r) => {
          setSets(r.sets);
          setCrates(r.crates);
        })
        .catch(() => {});
    window.addEventListener(SETS_CHANGED, reload);
    return () => window.removeEventListener(SETS_CHANGED, reload);
  }, []);

  useEffect(() => {
    setsApi
      .withCrates()
      .then(({ sets: all, crates }) => {
        setSets(all);
        setCrates(crates);
        const last = all.some((s) => s.id === lastSet) ? lastSet : null;
        setSelected(
          (cur) => cur ?? player.current?.id ?? last ?? all[0]?.id ?? null,
        );
      })
      .catch((e) => setError(String(e)));
  }, []);

  // How the list is organised: which crate, grouped and sorted how (kept).
  const [view, setView] = useState<CrateView>(ALL);
  const [groupBy, setGroupBy] = useStoredState<GroupBy>(
    "sets.groupBy",
    "none",
    GROUP_BYS,
  );
  const [sortBy, setSortBy] = useStoredState<SortBy>(
    "sets.sortBy",
    "added",
    SORT_BYS,
  );

  async function createCrate(name: string): Promise<Crate | null> {
    try {
      const crate = await setsApi.addCrate(name);
      setCrates((cur) =>
        cur.some((c) => c.id === crate.id) ? cur : [...cur, crate],
      );
      return crate;
    } catch (e) {
      setError(String(e));
      return null;
    }
  }
  async function renameCrate(id: string, name: string) {
    try {
      const crate = await setsApi.renameCrate(id, name);
      setCrates((cur) => cur.map((c) => (c.id === id ? crate : c)));
    } catch (e) {
      setError(String(e));
    }
  }
  async function removeCrate(id: string) {
    try {
      await setsApi.removeCrate(id);
      setCrates((cur) => cur.filter((c) => c.id !== id));
      setSets(
        (cur) =>
          cur?.map((s) => ({
            ...s,
            crates: (s.crates ?? []).filter((c) => c !== id),
          })) ?? null,
      );
      setView(ALL);
    } catch (e) {
      setError(String(e));
    }
  }

  const [results, setResults] = useState<YouTubeResult[] | null>(null);
  // A For you suggestion opened without saving it.
  const [previewSet, setPreviewSet] = useState<SavedSet | null>(null);
  // Where to go back to from a set opened without saving it.
  const [previewFrom, setPreviewFrom] = useState<string | null>(null);
  // Open a set's page without saving it (a suggestion, a search result, a
  // pasted link); `play` starts it too. Already saved: its own page.
  async function openSuggestion(url: string, play = false) {
    setError(null);
    try {
      const { set, saved } = await setsApi.preview(url);
      if (saved) {
        setSelected(saved);
      } else {
        setPreviewFrom(selected === PREVIEW ? previewFrom : selected);
        setPreviewSet(set);
        setSelected(PREVIEW);
      }
      if (play) player.load(set, { play: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const [searched, setSearched] = useState("");
  const isLink = (text: string) =>
    /^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be|soundcloud\.com|music\.apple\.com)\//i.test(
      text.trim(),
    ) || /^https?:\/\//i.test(text.trim());

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!link.trim()) return;
    if (!isLink(link)) return void search(link);
    await save(link);
  }

  // Listen first, save later: plays in the player bar without saving.
  // Play: the set's page, playing, without saving it.
  const listen = (url: string) => openSuggestion(url, true);

  async function search(q: string) {
    setAdding(true);
    setError(null);
    try {
      setResults(await setsApi.search(q));
      setSearched(q.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  }

  async function save(url: string) {
    setAdding(true);
    setError(null);
    try {
      const { set } = await setsApi.add(url);
      setSets((cur) =>
        cur?.some((s) => s.id === set.id) ? cur : [set, ...(cur ?? [])],
      );
      setSelected(set.id);
      setLink("");
      setResults(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  }

  const player = useSetPlayer();

  async function remove(id: string) {
    if (player.current?.id === id) player.close();
    try {
      await setsApi.remove(id);
      setSets((cur) => cur?.filter((s) => s.id !== id) ?? null);
      setSelected((cur) => (cur === id ? null : cur));
    } catch (e) {
      setError(String(e));
    }
  }

  const current = sets?.find((s) => s.id === selected) ?? null;
  useEffect(() => {
    if (current) setLastSet(current.id);
  }, [current, setLastSet]);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  async function favorite(set: SavedSet) {
    try {
      const updated = await setsApi.favorite(set.id, !set.favorite);
      // Favourites first, then newest: keep the list in that order.
      setSets(
        (cur) =>
          (cur?.map((x) => (x.id === updated.id ? updated : x)) ?? null)?.sort(
            (a, b) =>
              Number(!!b.favorite) - Number(!!a.favorite) ||
              b.added_at - a.added_at,
          ) ?? null,
      );
    } catch (e) {
      setError(String(e));
    }
  }
  // Filter: every word in the title, uploader, or an artist in its tracklist.
  const [setFilter, setSetFilter] = useState("");
  const words = setFilter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = sets?.filter(
    (s) =>
      !words.length ||
      words.every((w) =>
        [s.title, s.author ?? "", ...(s.tracklist ?? []).map((t) => t.artist)]
          .join(" ")
          .toLowerCase()
          .includes(w),
      ),
  );
  const inView = (matching ?? []).filter((s) =>
    view === ALL
      ? true
      : view === FAVOURITES
        ? s.favorite
        : s.crates?.includes(view),
  );
  const sorted = sortSets(inView, sortBy);
  // Favourites keep their own section at the top of the plain list.
  const plain = groupBy === "none" && view === ALL;
  const favorites = plain ? sorted.filter((s) => s.favorite) : [];
  const groups = groupSets(
    plain ? sorted.filter((s) => !s.favorite) : sorted,
    groupBy,
  );
  // Sets partway through, most recently played first (the full list only).
  const resume =
    view === ALL && !words.length
      ? sortSets((sets ?? []).filter(inProgress), "played").slice(0, 3)
      : [];
  const heading = (text: string, count?: number) => (
    <div className="flex items-baseline gap-1.5 px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">
      {text}
      {count !== undefined && (
        <span className="font-normal normal-case tracking-normal">{count}</span>
      )}
    </div>
  );

  const setRow = (s: SavedSet) => (
    <li key={s.id} className="group relative">
      <button
        onClick={() => setSelected(s.id)}
        className={cn(
          "flex w-full items-center gap-3 rounded-md p-2 pr-16 text-left",
          s.id === selected ? "bg-accent" : "hover:bg-accent/50",
        )}
      >
        <span className="relative shrink-0">
          {s.image ? (
            <img
              src={s.image}
              alt=""
              // One size for every set (YouTube 16:9, SoundCloud square art
              // cropped to fit), so the list lines up.
              className="h-10 w-[4.5rem] rounded object-cover"
            />
          ) : (
            <span className="block h-10 w-[4.5rem] rounded bg-muted" />
          )}
          <span className="absolute -bottom-1 -right-1 rounded bg-background p-0.5">
            <PlatformIcon platform={s.platform} className="h-3 w-3" />
          </span>
        </span>
        <div className="min-w-0">
          <div className="line-clamp-2 text-sm leading-snug">{s.title}</div>
          <div className="truncate text-xs text-muted-foreground">
            {s.author ?? PLATFORM[s.platform]}
            {s.tracklist ? ` · ${s.tracklist.length} tracks` : ""}
            {inProgress(s) ? ` · ${clock(s.position ?? 0)} in` : ""}
          </div>
        </div>
      </button>
      <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
        {confirmId === s.id ? (
          <>
            <button
              onClick={() => {
                setConfirmId(null);
                void remove(s.id);
              }}
              className="rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-medium text-white hover:bg-red-600/90"
            >
              Delete
            </button>
            <button
              onClick={() => setConfirmId(null)}
              aria-label="Cancel"
              title="Keep it"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => void favorite(s)}
              title={s.favorite ? "Remove from favourites" : "Favourite"}
              aria-label={s.favorite ? "Unfavourite" : "Favourite"}
              className={cn(
                "rounded p-1 hover:bg-accent",
                s.favorite
                  ? "text-amber-300"
                  : "text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
              )}
            >
              <Star className={cn("h-4 w-4", s.favorite && "fill-current")} />
            </button>
            <button
              onClick={() => setConfirmId(s.id)}
              title="Delete this set"
              aria-label="Delete"
              className="rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </li>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start justify-between gap-6 px-8 pb-4 pt-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Sets</h1>
          <p className="text-sm text-muted-foreground">
            Mixes and live sets to come back to.
          </p>
        </div>
        <form onSubmit={add} className="flex w-full max-w-md gap-2">
          <Input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="Search YouTube, or paste a YouTube, SoundCloud or Apple Music link"
          />
          <Button type="submit" disabled={adding || !link.trim()}>
            {adding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isLink(link) ? (
              <Plus className="h-4 w-4" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            {isLink(link) || !link.trim() ? "Save" : "Search"}
          </Button>
          {isLink(link) && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void listen(link)}
              title="Play without saving"
            >
              <Play className="h-4 w-4" /> Play
            </Button>
          )}
        </form>
      </header>
      {results && (
        <section className="mx-8 mb-4 max-h-[22rem] overflow-auto rounded-lg border border-border bg-card/60 p-2">
          <div className="mb-1 flex items-center justify-between px-2 pt-1">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <PlatformIcon platform="youtube" /> YouTube results for “
              {searched}”
            </h2>
            <button
              onClick={() => setResults(null)}
              title="Close the results"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {results.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground">
              Nothing found.
            </p>
          )}
          <ul className="space-y-0.5">
            {results.map((r) => {
              const saved = sets?.find(
                (s) => s.platform === "youtube" && s.key === r.id,
              );
              return (
                <li
                  key={r.id}
                  className="flex items-center gap-3 rounded-md p-2 hover:bg-accent/50"
                >
                  <button
                    onClick={() => void listen(r.url)}
                    title="Play without saving"
                    className="group relative h-10 w-[4.5rem] shrink-0 overflow-hidden rounded bg-muted"
                  >
                    {r.image && (
                      <img
                        src={r.image}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                      <Play className="h-4 w-4 text-white" />
                    </span>
                  </button>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 text-sm">{r.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {r.channel}
                      {r.published &&
                        ` · ${new Date(r.published).getFullYear()}`}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void listen(r.url)}
                    title="Play without saving"
                  >
                    <Play className="h-3.5 w-3.5" /> Play
                  </Button>
                  {saved ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelected(saved.id)}
                    >
                      Saved
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={adding}
                      onClick={() => void save(r.url)}
                    >
                      <Plus className="h-3.5 w-3.5" /> Save
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {error && <p className="px-8 pb-2 text-sm text-red-300">{error}</p>}

      <div className="flex min-h-0 flex-1 gap-6 px-8">
        <aside className="-ml-1 w-[19.25rem] shrink-0 overflow-auto pb-6 pl-1 pr-3 pt-1">
          <button
            onClick={() => setSelected(FOR_YOU)}
            className={cn(
              "mb-2 flex w-full items-center gap-3 rounded-md p-2 text-left",
              selected === FOR_YOU ? "bg-accent" : "hover:bg-accent/50",
            )}
          >
            <span className="flex h-10 w-[4.5rem] shrink-0 items-center justify-center rounded bg-sky-500/15">
              <Sparkles className="h-5 w-5 text-sky-300" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium">For you</span>
              <span className="block truncate text-xs text-muted-foreground">
                Sets by your artists
              </span>
            </span>
          </button>
          {!!sets?.length && (
            <>
              <SearchInput
                value={setFilter}
                onChange={setSetFilter}
                placeholder="Filter sets or artists"
                size="sm"
                className="mb-2"
              />
              <CrateBar
                crates={crates}
                sets={sets}
                view={view}
                onView={setView}
                onCreate={(name) =>
                  void createCrate(name).then((c) => c && setView(c.id))
                }
                onRename={(id, name) => void renameCrate(id, name)}
                onRemove={(id) => void removeCrate(id)}
              />
              <ListOptions
                group={groupBy}
                sort={sortBy}
                onGroup={setGroupBy}
                onSort={setSortBy}
              />
            </>
          )}
          {!!sets?.length && inView.length === 0 && (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              {words.length
                ? "No saved sets match."
                : view === FAVOURITES
                  ? "No favourites yet: star a set to keep it here."
                  : "No sets in this crate yet. Open a set and use its Crate button to add it."}
            </p>
          )}
          {sets === null && !error && <ListSkeleton rows={5} />}
          {sets?.length === 0 && (
            <div className="flex flex-col items-center gap-2 pt-16 text-center text-sm text-muted-foreground">
              <Radio className="h-8 w-8" />
              Paste a link to a set on YouTube or SoundCloud, or an Apple Music
              mix album, to keep it here.
            </div>
          )}
          {resume.length > 0 && (
            <>
              {heading("Continue listening")}
              <ul className="mb-3 space-y-1">{resume.map(setRow)}</ul>
            </>
          )}
          {favorites.length > 0 && (
            <>
              {heading("Favourites")}
              <ul className="mb-3 space-y-1">{favorites.map(setRow)}</ul>
            </>
          )}
          {groups.map((g) =>
            g.sets.length === 0 ? null : (
              <div key={g.key} className="mb-3">
                {g.label
                  ? heading(g.label, g.sets.length)
                  : (favorites.length > 0 || resume.length > 0) &&
                    heading("All sets")}
                <ul className="space-y-1">{g.sets.map(setRow)}</ul>
              </div>
            ),
          )}
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          {selected === PREVIEW && previewSet ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <button
                onClick={() => setSelected(previewFrom)}
                className="mb-2 flex items-center gap-1 self-start rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                ← Back{previewFrom === FOR_YOU ? " to For you" : ""}
              </button>
              <SetDetail
                key={previewSet.id}
                set={previewSet}
                onChanged={() => {}}
                onRemoved={() => {}}
                onSave={() => void save(previewSet.url)}
              />
            </div>
          ) : selected === FOR_YOU ? (
            <ForYouView
              onOpen={(url) => void openSuggestion(url)}
              onListen={(url) => void listen(url)}
              onSave={(url) => void save(url)}
              savedIds={
                new Set(
                  (sets ?? [])
                    .filter((x) => x.platform === "youtube")
                    .map((x) => x.key),
                )
              }
            />
          ) : current ? (
            <SetDetail
              key={current.id}
              set={current}
              onChanged={(s) =>
                setSets(
                  (cur) => cur?.map((x) => (x.id === s.id ? s : x)) ?? null,
                )
              }
              onRemoved={() => void remove(current.id)}
              crates={crates}
              onCreateCrate={createCrate}
            />
          ) : (
            sets &&
            sets.length > 0 && (
              <p className="pt-10 text-center text-sm text-muted-foreground">
                Pick a set to listen to it.
              </p>
            )
          )}
        </section>
      </div>
    </div>
  );
}
