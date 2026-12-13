import { SERVICE_NAME, ServiceIcon, serviceOf } from "@/components/ServiceIcon";
import { useEscape } from "@/lib/useEscape";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Loader2, Search, Square, X } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListSkeleton } from "@/components/ui/skeleton";
import { type MetadataEdits, type MetadataEntry, type MetadataStatus, type ScanState, metadata } from "@/features/library/api";
import { type SpotifyTrack, SpotifyApiError, openInSpotify, spotify, spotifyLimitText } from "@/features/spotify/api";
import { cn } from "@/lib/utils";

type Track = Omit<SpotifyTrack, "owned">;

const TABS: { id: MetadataStatus; label: string }[] = [
  { id: "suggested", label: "To review" },
  { id: "not_found", label: "Not found" },
  { id: "confirmed", label: "Confirmed" },
  { id: "rejected", label: "Rejected" },
];

function errorText(e: unknown): string {
  if (e instanceof SpotifyApiError) {
    if (e.code === "not_connected")
      return "Connect Spotify first (Settings or the Spotify tab).";
    const limit = spotifyLimitText(e);
    if (limit) return limit;
    return e.message;
  }
  return String(e);
}

function fileLabel(e: MetadataEntry) {
  return (
    <>
      <span className="text-foreground">{e.title}</span>
      {e.version && (
        <span className="text-muted-foreground"> ({e.version})</span>
      )}
      <div className="truncate text-xs text-muted-foreground">
        {e.artist || "Unknown artist"}
      </div>
    </>
  );
}

function TrackCard({ t, original }: { t: Track; original?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {t.image ? (
        <img
          src={t.image}
          alt=""
          className="h-12 w-12 shrink-0 rounded object-cover"
        />
      ) : (
        <div className="h-12 w-12 shrink-0 rounded bg-muted" />
      )}
      <div className="min-w-0">
        <div className="truncate text-sm">
          {t.title}
          {t.version && (
            <span className="text-muted-foreground"> ({t.version})</span>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {t.artist}
          {t.album && ` · ${t.album}`}
          {t.release_date && ` · ${t.release_date.slice(0, 4)}`}
          {t.label && ` · ${t.label}`}
        </div>
        {original && (
          <span className="mt-1 inline-block rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300">
            Original version only
          </span>
        )}
      </div>
    </div>
  );
}

/** Search Spotify by hand and pick a track for this file. */
function ManualSearch({
  initial,
  onPick,
}: {
  initial: string;
  onPick: (t: Track) => void;
}) {
  const [q, setQ] = useState(initial);
  const [hits, setHits] = useState<Track[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(e?: FormEvent) {
    e?.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      setHits(await spotify.search(q.trim()));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mt-3 space-y-2 rounded-md border border-border bg-background/50 p-3">
      <form onSubmit={run} className="flex gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" variant="outline" size="sm" disabled={busy}>
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          Search
        </Button>
      </form>
      {err && <p className="text-sm text-red-300">{err}</p>}
      {hits?.length === 0 && (
        <p className="text-sm text-muted-foreground">No matches.</p>
      )}
      {hits?.map((t) => (
        <div key={t.uri} className="flex items-center justify-between gap-3">
          <TrackCard t={t} />
          <Button size="sm" variant="outline" onClick={() => onPick(t)}>
            Use this
          </Button>
        </div>
      ))}
    </div>
  );
}

function Row({
  path,
  entry,
  onChange,
}: {
  path: string;
  entry: MetadataEntry;
  onChange: (path: string, e: MetadataEntry) => void;
}) {
  const [panel, setPanel] = useState<"none" | "others" | "search">("none");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function act(work: () => Promise<MetadataEntry>) {
    setBusy(true);
    setErr(null);
    try {
      onChange(path, await work());
      setPanel("none");
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const others = entry.candidates.filter((c) => c.uri !== entry.spotify?.uri);
  // When searching by hand, look for the original: drop the version.
  const query = `${entry.artist} ${entry.title}`.trim();

  return (
    <li className="rounded-lg border border-border bg-card p-4">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] items-center gap-4">
        <div className="min-w-0 text-sm" title={path}>
          {fileLabel(entry)}
        </div>
        <div className="min-w-0">
          {entry.spotify ? (
            <TrackCard
              t={entry.spotify}
              original={entry.match === "original"}
            />
          ) : (
            <span className="text-sm text-muted-foreground">
              No match found
            </span>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {entry.status !== "confirmed" && entry.spotify && (
            <Button
              size="sm"
              onClick={() => void act(() => metadata.confirm(path))}
              disabled={busy}
            >
              <Check className="h-4 w-4" /> Accept
            </Button>
          )}
          {entry.status !== "rejected" && entry.spotify && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void act(() => metadata.reject(path))}
              disabled={busy}
              title="Not this track"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      <div className="mt-2 flex gap-3 text-xs">
        {others.length > 0 && (
          <button
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
            onClick={() => setPanel(panel === "others" ? "none" : "others")}
          >
            <ChevronDown
              className={cn("h-3 w-3", panel === "others" && "rotate-180")}
            />
            {others.length} other {others.length === 1 ? "match" : "matches"}
          </button>
        )}
        <button
          className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
          onClick={() => setPanel(panel === "search" ? "none" : "search")}
        >
          <Search className="h-3 w-3" /> Search
        </button>
        {entry.spotify?.url && (
          <button
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
            onClick={() =>
              openInSpotify(entry.spotify!.uri, entry.spotify!.url)
            }
          >
            <ServiceIcon uri={entry.spotify.uri} className="h-3 w-3" /> Open in{" "}
            {SERVICE_NAME[serviceOf(entry.spotify.uri)]}
          </button>
        )}
      </div>
      {err && <p className="mt-2 text-sm text-red-300">{err}</p>}
      {panel === "others" && (
        <div className="mt-3 space-y-2">
          {others.map((c) => (
            <div
              key={c.uri}
              className="flex items-center justify-between gap-3"
            >
              <TrackCard t={c} />
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void act(() => metadata.confirm(path, { uri: c.uri }))
                }
                disabled={busy}
              >
                Use this
              </Button>
            </div>
          ))}
        </div>
      )}
      {panel === "search" && (
        <ManualSearch
          initial={query}
          onPick={(t) => void act(() => metadata.confirm(path, { track: t }))}
        />
      )}
    </li>
  );
}

const PAGE = 50;

/** Library metadata: the stored lookups, the scan job, and actions on them. */
export function useMetadata() {
  const [entries, setEntries] = useState<Record<string, MetadataEntry> | null>(
    null,
  );
  const [scan, setScan] = useState<ScanState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Set when a scan started here finishes, to show what it found.
  const [finished, setFinished] = useState<ScanState | null>(null);
  const poll = useRef<number | null>(null);
  const wasRunning = useRef(false);

  async function load() {
    try {
      const r = await metadata.all();
      setEntries(r.entries);
      setScan(r.scan);
      if (wasRunning.current && !r.scan.running) setFinished(r.scan);
      wasRunning.current = r.scan.running;
      return r.scan;
    } catch (e) {
      setErr(errorText(e));
      return null;
    }
  }

  function watch() {
    if (poll.current !== null) return;
    poll.current = window.setInterval(async () => {
      const s = await load();
      if (!s?.running && poll.current !== null) {
        window.clearInterval(poll.current);
        poll.current = null;
      }
    }, 1500);
  }

  useEffect(() => {
    void load().then((s) => s?.running && watch());
    return () => {
      if (poll.current !== null) window.clearInterval(poll.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start(mode: "missing" | "all") {
    setErr(null);
    setFinished(null);
    try {
      const s = await metadata.scan(mode);
      setScan(s);
      wasRunning.current = true;
      watch();
    } catch (e) {
      setErr(errorText(e));
    }
  }

  async function stop() {
    setScan(await metadata.stop());
  }

  async function confirmExact() {
    setErr(null);
    try {
      await metadata.confirmExact();
      await load();
    } catch (e) {
      setErr(errorText(e));
    }
  }

  const update = (path: string, e: MetadataEntry) =>
    setEntries((cur) => ({ ...(cur ?? {}), [path]: e }));

  const counts = useMemo(() => {
    const c: Record<MetadataStatus, number> = {
      suggested: 0,
      not_found: 0,
      confirmed: 0,
      rejected: 0,
    };
    for (const e of Object.values(entries ?? {})) c[e.status] += 1;
    return c;
  }, [entries]);

  return {
    entries,
    scan,
    err,
    counts,
    finished,
    dismissFinished: () => setFinished(null),
    confirmExact,
    start,
    stop,
    update,
  };
}

export type Metadata = ReturnType<typeof useMetadata>;

/** Find metadata / Rescan all / Stop, for the Library header. */
export function MetadataScanButtons({
  md,
  connected,
}: {
  md: Metadata;
  connected: boolean;
}) {
  if (md.scan?.running) {
    return (
      <Button variant="outline" size="sm" onClick={() => void md.stop()}>
        <Square className="h-4 w-4" /> Stop
      </Button>
    );
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => void md.start("missing")}
        disabled={!connected}
        title={
          connected
            ? "Look up tracks not checked yet"
            : "Connect Spotify in Settings first"
        }
      >
        <Search className="h-4 w-4" /> Find metadata
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void md.start("all")}
        disabled={!connected}
        title="Look up everything again, except tracks you've confirmed"
      >
        Rescan all
      </Button>
    </>
  );
}

/** Scan progress and errors, shown under the Library header while relevant. */
export function MetadataScanStatus({ md }: { md: Metadata }) {
  const scan = md.scan;
  const pct =
    scan && scan.total > 0 ? Math.round((scan.done / scan.total) * 100) : 0;
  return (
    <>
      {scan?.running && (
        <div className="px-8 pt-4">
          <div className="mb-1 flex justify-between text-xs text-muted-foreground">
            <span>Looking up tracks on Deezer…</span>
            <span>
              {scan.done} / {scan.total || "…"}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}
      {md.finished && !scan?.running && !md.finished.error && (
        <div className="mx-8 mt-4 flex items-center justify-between gap-4 rounded-md border border-border bg-card px-4 py-2 text-sm">
          <span>
            {md.finished.done === 0
              ? "Every track has already been looked up. Use Rescan all to check them again."
              : `Looked up ${md.finished.done} ${md.finished.done === 1 ? "track" : "tracks"}: ${
                  md.finished.results?.suggested ?? 0
                } found (waiting for your review), ${
                  md.finished.results?.not_found ?? 0
                } not found${
                  md.finished.results?.genres
                    ? `, genres added for ${md.finished.results.genres}`
                    : ""
                }.`}
          </span>
          <button
            onClick={md.dismissFinished}
            className="text-muted-foreground hover:text-foreground"
            title="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {scan?.error && !scan.running && (
        <p className="px-8 pt-4 text-sm text-red-300">
          The last metadata scan stopped: {scan.error}. Finding metadata again
          picks up where it left off.
        </p>
      )}
      {md.err && <p className="px-8 pt-4 text-sm text-red-300">{md.err}</p>}
    </>
  );
}

/** MusicBrainz genres for the entry's current match (stale ones are ignored). */
export function currentGenres(entry: MetadataEntry | undefined): string[] {
  const isrc = entry?.spotify?.isrc;
  return isrc && entry?.genres?.isrc === isrc ? entry.genres.names : [];
}

/** Per-track metadata status for the Library table; click to edit. */
export function MetadataMark({
  entry,
  onOpen,
}: {
  entry: MetadataEntry | undefined;
  onOpen: () => void;
}) {
  if (!entry) return null;
  const pill =
    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-colors";
  const t = entry.spotify;
  const [label, look, hint] =
    entry.status === "confirmed"
      ? [
          "Synced",
          "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25",
          [t?.album, t?.release_date?.slice(0, 4), t?.label]
            .filter(Boolean)
            .join(" · "),
        ]
      : entry.status === "suggested"
        ? [
            "Review",
            "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25",
            "A Spotify match is waiting for your review",
          ]
        : entry.status === "rejected"
          ? [
              "Skipped",
              "bg-muted text-muted-foreground hover:bg-accent",
              "You rejected the match",
            ]
          : [
              "Not found",
              "bg-muted text-muted-foreground hover:bg-accent",
              "Not found",
            ];
  return (
    <button
      onClick={onOpen}
      className={cn(pill, look)}
      title={`${hint ? `${hint}. ` : ""}Click to edit.`}
    >
      {entry.status === "confirmed" && (
        <ServiceIcon uri={entry.spotify?.uri} className="h-3 w-3" />
      )}
      {label}
    </button>
  );
}

const FIELDS: {
  key: keyof MetadataEdits;
  label: string;
  placeholder: string;
}[] = [
  { key: "album", label: "Album", placeholder: "Album or release" },
  {
    key: "release_date",
    label: "Release date",
    placeholder: "e.g. 2017 or 2017-09-01",
  },
  { key: "label", label: "Label", placeholder: "Record label" },
  { key: "genre", label: "Genre", placeholder: "e.g. Breaks, Deep House" },
];

/** Edit one track's metadata: its Spotify match, and the details by hand. */
export function MetadataDialog({
  path,
  entry,
  md,
  onClose,
}: {
  path: string;
  entry: MetadataEntry;
  md: Metadata;
  onClose: () => void;
}) {
  useEscape(onClose);
  const fromSpotify = (k: keyof MetadataEdits): string =>
    (k === "genre"
      ? currentGenres(entry).join(", ")
      : (entry.spotify?.[k] as string | null | undefined)) ?? "";
  const [values, setValues] = useState<MetadataEdits>(() =>
    Object.fromEntries(
      FIELDS.map((f) => [f.key, entry.edits?.[f.key] ?? fromSpotify(f.key)]),
    ),
  );
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    // Store only what differs from Spotify; blanks clear an edit.
    const fields: MetadataEdits = {};
    for (const f of FIELDS) {
      const v = (values[f.key] ?? "").trim();
      fields[f.key] = v && v !== fromSpotify(f.key) ? v : "";
    }
    try {
      md.update(path, await metadata.edit(path, fields));
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  // Rendered at the top of the page so it sits above the set player.
  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6 motion-safe:animate-appear"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="max-h-full w-full max-w-3xl overflow-auto rounded-xl border border-border bg-background p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">
              {entry.title}
              {entry.version && (
                <span className="text-muted-foreground">
                  {" "}
                  ({entry.version})
                </span>
              )}
            </h2>
            <p className="truncate text-sm text-muted-foreground" title={path}>
              {entry.artist || "Unknown artist"} · {path}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground"
            title="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Spotify match
        </h3>
        <ul>
          <Row path={path} entry={entry} onChange={md.update} />
        </ul>

        <form onSubmit={save} className="mt-6">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Details
          </h3>
          <div className="grid grid-cols-2 gap-3">
            {FIELDS.map((f) => (
              <label key={f.key} className="block text-sm">
                <span className="mb-1 block text-xs text-muted-foreground">
                  {f.label}
                </span>
                <Input
                  value={values[f.key] ?? ""}
                  placeholder={f.placeholder}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, [f.key]: e.target.value }))
                  }
                />
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Saved in the app only; your files aren’t changed. Genre comes from
            MusicBrainz.
          </p>
          {err && <p className="mt-2 text-sm text-red-300">{err}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              Save details
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

/** The review list: tabs by status, a row per looked-up file. */
export function MetadataReview({ md }: { md: Metadata }) {
  const [tab, setTab] = useState<MetadataStatus>("suggested");
  const [shown, setShown] = useState(PAGE);

  const exact = useMemo(
    () =>
      Object.values(md.entries ?? {}).filter(
        (e) => e.status === "suggested" && e.match === "exact",
      ).length,
    [md.entries],
  );
  const [accepting, setAccepting] = useState(false);

  const rows = useMemo(
    () =>
      Object.entries(md.entries ?? {})
        .filter(([, e]) => e.status === tab)
        .sort(([a], [b]) => a.localeCompare(b)),
    [md.entries, tab],
  );

  return (
    <div>
      <div className="mb-3 flex items-center gap-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setTab(t.id);
              setShown(PAGE);
            }}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm",
              tab === t.id
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50",
            )}
          >
            {t.label}{" "}
            <span className="text-xs text-muted-foreground">
              {md.counts[t.id]}
            </span>
          </button>
        ))}
        {tab === "suggested" && exact > 0 && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={accepting}
            onClick={async () => {
              setAccepting(true);
              await md.confirmExact();
              setAccepting(false);
            }}
            title="Accept every match that's the same cut. 'Original version only' matches stay for you to check."
          >
            <Check className="h-4 w-4" /> Accept all exact matches ({exact})
          </Button>
        )}
      </div>
      {md.entries === null && <ListSkeleton rows={6} />}
      {md.entries && rows.length === 0 && (
        <p className="pt-10 text-center text-sm text-muted-foreground">
          {Object.keys(md.entries).length === 0
            ? "Nothing looked up yet. Use Find metadata to start."
            : "Nothing here."}
        </p>
      )}
      <ul className="space-y-2">
        {rows.slice(0, shown).map(([path, e]) => (
          <Row key={path} path={path} entry={e} onChange={md.update} />
        ))}
      </ul>
      {rows.length > shown && (
        <div className="pt-4 text-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShown((n) => n + PAGE)}
          >
            Show more ({rows.length - shown} left)
          </Button>
        </div>
      )}
    </div>
  );
}
