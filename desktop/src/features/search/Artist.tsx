import { SERVICE_NAME, ServiceIcon, serviceOf } from "@/components/ServiceIcon";
import { ArrowLeft, Disc3, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Cover, TrackRow, WishButton } from "@/features/search/TrackParts";
import { Button } from "@/components/ui/button";
import {
  type ArtistRef,
  type CatalogueRelease,
  type CatalogueTrack,
  openTrackLink,
  catalogue,
  catalogueLimitText,
} from "@/features/catalogue/api";
import { useWishlist } from "@/features/wishlist/useWishlist";
import { cn } from "@/lib/utils";

// Pages are cached for the session: a prolific artist's releases take several
// requests (10 per page), so going back and forth is free.
type ArtistData = Awaited<ReturnType<typeof catalogue.artist>>;
const artistCache = new Map<string, ArtistData>();
const albumCache = new Map<
  string,
  { album: CatalogueRelease; tracks: CatalogueTrack[] }
>();
// "Appears on" is often half an artist's releases: loaded only when asked for.
const appearsCache = new Map<string, CatalogueRelease[]>();
// The full discography, once asked for ("Show all"): pages cost quota.
const fullCache = new Map<string, CatalogueRelease[]>();
const popularCache = new Map<string, CatalogueTrack[]>();
const loadingArtists = new Set<string>();

/** Start loading an artist's page before it's opened (e.g. on hover). */
export function prefetchArtist(id: string) {
  if (artistCache.has(id) || loadingArtists.has(id)) return;
  loadingArtists.add(id);
  catalogue
    .artist(id)
    .then((d) => artistCache.set(id, d))
    .catch(() => {})
    .finally(() => loadingArtists.delete(id));
}

function errorText(e: unknown) {
  return catalogueLimitText(e) ?? (e instanceof Error ? e.message : String(e));
}

function Retry({ err, onRetry }: { err: string; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-3 py-6 text-sm text-red-300">
      <span>{err}</span>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function useCached<T>(
  cache: Map<string, T>,
  id: string,
  load: (id: string) => Promise<T>,
) {
  const [data, setData] = useState<T | null>(() => cache.get(id) ?? null);
  const [err, setErr] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setErr(null);
    const hit = cache.get(id);
    setData(hit ?? null);
    if (hit) return;
    load(id)
      .then((d) => {
        cache.set(id, d);
        if (live) setData(d);
      })
      .catch((e) => live && setErr(errorText(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, attempt]);
  return { data, err, retry: () => setAttempt((n) => n + 1) };
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button
      onClick={onBack}
      title="Back"
      className="flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur hover:bg-black/60"
    >
      <ArrowLeft className="h-5 w-5" />
    </button>
  );
}

function Loading() {
  return (
    <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> Loading…
    </div>
  );
}

function CardSkeletons() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="p-3">
          <div className="aspect-square w-full animate-pulse rounded bg-muted" />
          <div className="mt-2 h-3 w-3/4 animate-pulse rounded bg-muted" />
          <div className="mt-1.5 h-2.5 w-1/2 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "album", label: "Albums" },
  { id: "single", label: "Singles & EPs" },
  { id: "appears_on", label: "Appears on" },
] as const;
type Filter = (typeof FILTERS)[number]["id"];

const TYPE_LABEL: Record<string, string> = {
  album: "Album",
  single: "Single",
  compilation: "Compilation",
};

/** The artist's popular songs: numbered, 5 shown, "See more". */
function Popular({
  artistId,
  name,
  onArtist,
}: {
  artistId: string;
  name: string | undefined;
  onArtist: (a: ArtistRef) => void;
}) {
  const [tracks, setTracks] = useState<CatalogueTrack[] | null>(
    () => popularCache.get(artistId) ?? null,
  );
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const wishes = useWishlist();

  useEffect(() => {
    if (tracks || !name) return;
    let live = true;
    catalogue
      .artistTracks(artistId, name)
      .then((t) => {
        popularCache.set(artistId, t);
        if (live) setTracks(t);
      })
      .catch((e) => live && setErr(errorText(e)));
    return () => {
      live = false;
    };
  }, [artistId, name, tracks]);

  if (tracks?.length === 0) return null;
  const shown = all ? tracks : tracks?.slice(0, 5);

  return (
    <section className="mb-8">
      <div className="mb-2 flex items-baseline gap-3">
        <h2 className="text-2xl font-bold tracking-tight">Popular</h2>
        <span
          className="text-xs text-muted-foreground"
          title="The artist's most played tracks, from Deezer."
        >
          Deezer’s top tracks
        </span>
      </div>
      {err && <p className="text-sm text-red-300">{err}</p>}
      {!tracks && !err && (
        <div className="space-y-2">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 px-2 py-1.5">
              <div className="h-10 w-10 animate-pulse rounded bg-muted" />
              <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
            </div>
          ))}
        </div>
      )}
      {shown && (
        <ul className="max-w-4xl">
          {shown.map((t, i) => (
            <li key={t.uri} className="flex items-center gap-2">
              <span className="w-6 shrink-0 text-right text-sm tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <TrackRow
                  t={t}
                  onArtist={onArtist}
                  action={
                    <>
                      {!t.owned && (
                        <WishButton
                          on={!!wishes.wishFor(t)}
                          onAdd={() =>
                            void wishes.add(t, {
                              search: `artist: ${name ?? ""}`,
                            })
                          }
                          onRemove={() => {
                            const w = wishes.wishFor(t);
                            if (w) void wishes.remove(w.uri);
                          }}
                        />
                      )}
                      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                        {duration(t.duration_ms)}
                      </span>
                    </>
                  }
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {tracks && tracks.length > 5 && (
        <button
          onClick={() => setAll((a) => !a)}
          className="mt-2 px-2 text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          {all ? "Show less" : "See more"}
        </button>
      )}
    </section>
  );
}

/** An artist: a banner with their photo and name, then their discography. */
export function ArtistPage({
  id,
  initial,
  onBack,
  onRelease,
  onArtist,
}: {
  id: string;
  onArtist: (a: ArtistRef) => void;
  /** What's already known (e.g. from the search preview), shown at once. */
  initial?: { name?: string; image?: string | null };
  onBack: () => void;
  onRelease: (r: CatalogueRelease) => void;
}) {
  const { data, err, retry } = useCached(artistCache, id, (i) =>
    catalogue.artist(i),
  );
  const [filter, setFilter] = useState<Filter>("all");
  const [appears, setAppears] = useState<CatalogueRelease[] | null>(
    () => appearsCache.get(id) ?? null,
  );
  const [appearsErr, setAppearsErr] = useState<string | null>(null);

  useEffect(() => {
    if (filter !== "appears_on" || appears) return;
    let live = true;
    catalogue
      .artistReleases(id, "appears_on")
      .then((r) => {
        appearsCache.set(id, r);
        if (live) setAppears(r);
      })
      .catch((e) => live && setAppearsErr(errorText(e)));
    return () => {
      live = false;
    };
  }, [filter, appears, id]);

  const name = data?.artist.name ?? initial?.name;
  const image = data?.artist.image ?? initial?.image ?? null;

  const [full, setFull] = useState<CatalogueRelease[] | null>(
    () => fullCache.get(id) ?? null,
  );
  const [loadingAll, setLoadingAll] = useState(false);
  const [allErr, setAllErr] = useState<string | null>(null);

  async function showAll() {
    setLoadingAll(true);
    setAllErr(null);
    try {
      const r = await catalogue.artistReleases(id, "album,single");
      fullCache.set(id, r);
      setFull(r);
    } catch (e) {
      setAllErr(errorText(e));
    } finally {
      setLoadingAll(false);
    }
  }

  const releases = useMemo(() => {
    if (filter === "appears_on") return appears;
    if (!data) return null;
    const list = full ?? data.releases;
    if (filter === "all") return list;
    return list.filter((r) =>
      filter === "album"
        ? r.group === "album" || r.group === "compilation"
        : r.group === filter,
    );
  }, [data, full, filter, appears]);

  const available = useMemo(() => {
    const groups = new Set(data?.releases.map((r) => r.group));
    return FILTERS.filter(
      (f) =>
        f.id === "all" ||
        f.id === "appears_on" ||
        groups.has(f.id) ||
        (f.id === "album" && groups.has("compilation")),
    );
  }, [data]);

  const url = data?.artist.url;

  return (
    <div className="min-h-0 flex-1 overflow-auto pb-10">
      {/* Banner: the artist's photo fading into the page, name on top. */}
      <div className="relative h-72 overflow-hidden">
        {image ? (
          <img
            src={image}
            alt=""
            className="absolute inset-0 h-full w-full scale-105 object-cover object-[center_30%]"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-primary/40 to-muted" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/50 to-black/20" />
        <div className="absolute left-6 top-4">
          <BackButton onBack={onBack} />
        </div>
        <div className="absolute bottom-6 left-8 right-8">
          <div className="text-xs font-medium uppercase tracking-wider text-white/80">
            Artist
          </div>
          <h1 className="mt-1 truncate text-6xl font-extrabold tracking-tight text-white drop-shadow-lg">
            {name ?? (err ? "Artist" : "…")}
          </h1>
        </div>
      </div>

      <div className="px-8">
        <div className="h-[4.5rem] py-5">
          {url && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => openTrackLink(data?.artist.uri, url)}
            >
              <ServiceIcon uri={data?.artist.uri} /> Open in{" "}
              {SERVICE_NAME[serviceOf(data?.artist.uri)]}
            </Button>
          )}
        </div>
        {err && <Retry err={err} onRetry={retry} />}
        {!err && <Popular artistId={id} name={name} onArtist={onArtist} />}
        {!err && (
          <>
            <h2 className="mb-3 text-2xl font-bold tracking-tight">
              Discography
            </h2>
            <div className="mb-5 flex min-h-[2.25rem] flex-wrap gap-2">
              {available.map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilter(f.id)}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-sm transition-colors",
                    filter === f.id
                      ? "bg-foreground text-background"
                      : "bg-accent/70 text-foreground hover:bg-accent",
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
            {filter === "appears_on" && appearsErr && (
              <p className="text-sm text-red-300">{appearsErr}</p>
            )}
            {releases === null && !(filter === "appears_on" && appearsErr) && (
              <CardSkeletons />
            )}
            {filter !== "appears_on" && data?.releases_unavailable && (
              <p className="mb-3 text-sm text-amber-300">
                Release lists are limited right now. They’ll show up again
                later; the rest of the page works.
              </p>
            )}
            {releases?.length === 0 && !data?.releases_unavailable && (
              <p className="text-sm text-muted-foreground">Nothing here.</p>
            )}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
              {releases?.map((r) => (
                <button
                  key={r.id}
                  onClick={() => onRelease(r)}
                  className="group rounded-lg p-3 text-left transition-colors hover:bg-accent/50"
                >
                  <Cover
                    src={r.image}
                    className="aspect-square w-full shadow-lg"
                  />
                  <div
                    className="mt-2 truncate text-sm font-medium"
                    title={r.name}
                  >
                    {r.name}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {r.year}
                    {r.year && " · "}
                    {r.group === "appears_on"
                      ? r.artists.slice(0, 2).join(", ")
                      : (TYPE_LABEL[r.type] ?? "Album")}
                  </div>
                </button>
              ))}
            </div>
            {filter !== "appears_on" && data?.more && !full && (
              <div className="pt-4">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void showAll()}
                  disabled={loadingAll}
                >
                  {loadingAll ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : null}
                  Show all {data.total_releases} releases
                </Button>
                {allErr && (
                  <p className="mt-2 text-sm text-red-300">{allErr}</p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function duration(ms: number | null | undefined) {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A release: big cover and title, then its tracks. */
export function AlbumPage({
  id,
  onBack,
  onArtist,
}: {
  id: string;
  onBack: () => void;
  onArtist: (a: ArtistRef) => void;
}) {
  const { data, err, retry } = useCached(albumCache, id, catalogue.album);
  const wishes = useWishlist();
  const album = data?.album;
  const owned = data?.tracks.filter((t) => t.owned).length ?? 0;

  return (
    <div className="min-h-0 flex-1 overflow-auto pb-10">
      <div className="relative overflow-hidden">
        {album?.image && (
          <img
            src={album.image}
            alt=""
            className="absolute inset-0 h-full w-full scale-150 object-cover opacity-40 blur-3xl"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background to-transparent" />
        <div className="relative px-8 pb-6 pt-4">
          <BackButton onBack={onBack} />
          <div className="mt-4 flex items-end gap-6">
            {album ? (
              <Cover
                src={album.image}
                className="h-48 w-48 shrink-0 shadow-2xl"
              />
            ) : (
              <div className="flex h-48 w-48 shrink-0 items-center justify-center rounded bg-muted">
                <Disc3 className="h-10 w-10 text-muted-foreground" />
              </div>
            )}
            <div className="min-w-0 pb-1">
              <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {album ? (TYPE_LABEL[album.type] ?? "Album") : ""}
              </div>
              <h1 className="mt-1 line-clamp-2 text-5xl font-extrabold tracking-tight">
                {album?.name ?? (err ? "Release" : "…")}
              </h1>
              {album && (
                <div className="mt-3 flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {(album.artist_refs ?? []).length > 0
                      ? album.artist_refs!.map((a, i) => (
                          <span key={a.id}>
                            {i > 0 && ", "}
                            <button
                              onClick={() => onArtist(a)}
                              className="hover:underline"
                            >
                              {a.name}
                            </button>
                          </span>
                        ))
                      : album.artists.join(", ")}
                  </span>
                  {album.year && <span>· {album.year}</span>}
                  <span>
                    · {data.tracks.length}{" "}
                    {data.tracks.length === 1 ? "track" : "tracks"}
                  </span>
                  {owned > 0 && <span>· {owned} in your library</span>}
                  {album.label && <span>· {album.label}</span>}
                </div>
              )}
              {album?.url && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => openTrackLink(album.uri, album.url)}
                >
                  <ServiceIcon uri={album.uri} /> Open in{" "}
                  {SERVICE_NAME[serviceOf(album.uri)]}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="px-8">
        {err && <Retry err={err} onRetry={retry} />}
        {wishes.error && (
          <p className="py-2 text-sm text-red-300">{wishes.error}</p>
        )}
        {!data && !err && <Loading />}
        {data && (
          <ul>
            {data.tracks.map((t, i) => (
              <li key={t.uri} className="flex items-center gap-2">
                <span className="w-6 shrink-0 text-right text-sm tabular-nums text-muted-foreground">
                  {t.track_number ?? i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <TrackRow
                    t={t}
                    hideArt
                    onArtist={onArtist}
                    action={
                      <>
                        {t.owned ? null : (
                          <WishButton
                            on={!!wishes.wishFor(t)}
                            onAdd={() =>
                              void wishes.add(t, {
                                release_name: album?.name ?? "",
                              })
                            }
                            onRemove={() => {
                              const w = wishes.wishFor(t);
                              if (w) void wishes.remove(w.uri);
                            }}
                          />
                        )}
                        <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                          {duration(t.duration_ms)}
                        </span>
                      </>
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
