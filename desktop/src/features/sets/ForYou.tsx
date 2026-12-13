import { EyeOff, Pin, PinOff, Play, Plus, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type ForYou, setsApi } from "@/features/sets/api";
import { open1001 } from "@/features/tracklists/api";
import { cn } from "@/lib/utils";

/** Sets by the user's artists (from their library, wishlist and saved sets)
 *  that they haven't saved, with ways to tune who's in it. */
export function ForYouView({
  onOpen,
  onListen,
  onSave,
  savedIds,
}: {
  /** Open a suggestion's page (player and tracklist) without saving it. */
  onOpen: (url: string) => void;
  onListen: (url: string) => void;
  onSave: (url: string) => void;
  /** YouTube ids of sets already saved (hidden once saved from here). */
  savedIds: Set<string>;
}) {
  const [data, setData] = useState<ForYou | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setData(await setsApi.forYou());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function artist(
    name: string,
    action: "pin" | "unpin" | "hide" | "unhide",
  ) {
    await setsApi.artist(name, action);
    void load();
  }
  async function dismiss(id: string) {
    setData(
      (d) =>
        d && {
          ...d,
          rows: d.rows.map((r) => ({
            ...r,
            sets: r.sets.filter((v) => v.id !== id),
          })),
        },
    );
    await setsApi.dismiss(id);
  }

  if (error) return <p className="pt-6 text-sm text-red-300">{error}</p>;
  if (!data) return <ListSkeleton rows={6} />;

  const pinned = new Set(data.preferences.pinned.map((p) => p.toLowerCase()));

  return (
    <div className="min-h-0 flex-1 overflow-auto pb-8">
      <header className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Sparkles className="h-5 w-5 text-sky-300" /> For you
        </h2>
        <p className="text-sm text-muted-foreground">
          Sets by the artists in your library, wishlist and saved sets. Pin the
          ones you want more of; hide the ones you don’t.
        </p>
      </header>

      {data.artists.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nothing to go on yet: add music to your library, tracks to your
          wishlist, or save a few sets.
        </p>
      )}

      <div className="space-y-6">
        {data.artists.map((a) => {
          const row = data.rows.find((r) => r.artist === a.name);
          const isPinned = pinned.has(a.name.toLowerCase());
          return (
            <section key={a.name}>
              <div className="mb-2 flex items-center gap-1">
                <h3 className="mr-2 text-sm font-semibold">{a.name}</h3>
                <button
                  onClick={() =>
                    void artist(a.name, isPinned ? "unpin" : "pin")
                  }
                  title={isPinned ? "Unpin" : "Pin: always suggest this artist"}
                  className={cn(
                    "rounded p-1 hover:bg-accent",
                    isPinned ? "text-sky-300" : "text-muted-foreground",
                  )}
                >
                  {isPinned ? (
                    <PinOff className="h-3.5 w-3.5" />
                  ) : (
                    <Pin className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  onClick={() => void artist(a.name, "hide")}
                  title="Don't suggest this artist"
                  className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <EyeOff className="h-3.5 w-3.5" />
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => open1001({ query: a.name })}
                  title="See this artist's sets on 1001Tracklists"
                  className="ml-auto text-sky-300 hover:text-sky-200"
                >
                  On 1001Tracklists
                </Button>
              </div>
              {!row ? (
                <p className="text-xs text-muted-foreground">
                  Looked up soon (a few artists a day, to stay within YouTube’s
                  limits).
                </p>
              ) : row.sets.filter((v) => !savedIds.has(v.id)).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No new sets found on YouTube.
                </p>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
                  {row.sets
                    .filter((v) => !savedIds.has(v.id))
                    .slice(0, 8)
                    .map((v) => (
                      <div
                        key={v.id}
                        className="group relative overflow-hidden rounded-lg border border-border/60 bg-card/40"
                      >
                        <button
                          onClick={() => onOpen(v.url)}
                          title="Open (player and tracklist), without saving"
                          className="relative block aspect-video w-full bg-muted"
                        >
                          {v.image && (
                            <img
                              src={v.image}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          )}
                          <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                            <Play className="h-6 w-6 text-white" />
                          </span>
                        </button>
                        <button
                          onClick={() => void dismiss(v.id)}
                          title="Not interested"
                          aria-label="Not interested"
                          className="absolute right-1 top-1 rounded bg-black/60 p-1 text-white opacity-0 hover:bg-black/80 group-hover:opacity-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                        <div className="p-2">
                          <button
                            onClick={() => onOpen(v.url)}
                            className="line-clamp-2 text-left text-xs leading-snug hover:underline"
                          >
                            {v.title}
                          </button>
                          <div className="mt-1 flex items-center justify-between gap-2">
                            <span className="truncate text-[11px] text-muted-foreground">
                              {v.channel}
                            </span>
                            <button
                              onClick={() => onListen(v.url)}
                              title="Play now without opening"
                              aria-label="Play"
                              className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                            >
                              <Play className="h-3 w-3" />
                            </button>
                            <button
                              onClick={() => onSave(v.url)}
                              className="flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-sky-300 hover:bg-accent"
                            >
                              <Plus className="h-3 w-3" /> Save
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {data.waiting > 0 && (
        <p className="mt-6 text-xs text-muted-foreground">
          {data.waiting} more artist{data.waiting === 1 ? "" : "s"} will be
          looked up over the next days.
        </p>
      )}
      {data.preferences.hidden.length > 0 && (
        <p className="mt-4 text-xs text-muted-foreground">
          Hidden:{" "}
          {data.preferences.hidden.map((h, i) => (
            <span key={h}>
              {i > 0 && ", "}
              <button
                onClick={() => void artist(h, "unhide")}
                title="Show again"
                className="text-sky-300 hover:underline"
              >
                {h}
              </button>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
