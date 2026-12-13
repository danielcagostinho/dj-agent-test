import { useEscape } from "@/lib/useEscape";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  ListPlus,
  Loader2,
  Pencil,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { setsApi } from "@/features/sets/api";
import { SpotifyApiError, type SpotifyPlaylist, openInSpotify, spotify, spotifyLimitText } from "@/features/spotify/api";
import { open1001, readClipboard } from "@/features/tracklists/api";
import { type TracklistLine, type TracklistMatch, wishlistApi } from "@/features/wishlist/api";
import { cn } from "@/lib/utils";

type Row = {
  line: TracklistLine;
  state: "waiting" | "searching" | "done" | "failed";
  result?: TracklistMatch;
  picked: boolean;
  /** For a line Spotify couldn't check: owned / wished for, by name. */
  local?: { owned: boolean; wished: boolean };
};

const AT_ONCE = 4; // lines looked up together (answers are cached a day)
const BUSY_WAIT_MS = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Paste a DJ set's tracklist, see each track matched (on Deezer; on Spotify
 *  for a Spotify playlist), and add the
 *  ones you want to the wishlist in one go. */
export function TracklistImport({
  onClose,
  onAdded,
  initial,
  playlist,
}: {
  onClose: () => void;
  onAdded: (count: number) => void;
  /** Start from a saved set's tracklist: looked up straight away. */
  initial?: { text: string; name?: string; url?: string | null };
  /** Make a Spotify playlist of the tracks (in set order) instead of adding
   *  them to the wishlist: everything found is ticked, IDs are left out. */
  playlist?: { name: string; description: string };
}) {
  useEscape(onClose);
  const forPlaylist = !!playlist;
  // A Spotify playlist needs Spotify's tracks; the wishlist uses Deezer.
  const service = forPlaylist ? "spotify" : "deezer";
  const [made, setMade] = useState<SpotifyPlaylist | null>(null);
  const startsPicked = (r: TracklistMatch) =>
    r.match ? forPlaylist || !r.wished : !forPlaylist;
  const [text, setText] = useState(initial?.text ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  // The tracklist's web page: needed to keep IDs, so you can check back later.
  const [url, setUrl] = useState(initial?.url ?? "");
  const link = /^https?:\/\/\S+$/.test(url.trim()) ? url.trim() : null;
  const [rows, setRows] = useState<Row[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const stopped = useRef(false);
  useEffect(
    () => () => {
      stopped.current = true; // closing stops the lookups
    },
    [],
  );

  const update = (i: number, patch: Partial<Row>) =>
    setRows(
      (cur) => cur && cur.map((r, n) => (n === i ? { ...r, ...patch } : r)),
    );

  async function find() {
    setError(null);
    let lines: TracklistLine[];
    try {
      const parsed = await wishlistApi.parseTracklist(text);
      lines = parsed.tracks;
      if (parsed.url && !url.trim()) setUrl(parsed.url);
      if (parsed.title && !name.trim()) setName(parsed.title);
    } catch (e) {
      setError(String(e));
      return;
    }
    if (!lines.length) {
      setError(
        "No tracks found. Put one per line, as “Artist - Title”, e.g. “Artist - Title (Extended Mix)”.",
      );
      return;
    }
    const start: Row[] = lines.map((line) => ({
      line,
      state: line.id ? "done" : "waiting",
      // IDs start ticked too; they only count once there's a tracklist link.
      picked: line.id && !forPlaylist,
    }));
    setRows(start);
    stopped.current = false;

    const queue = start.flatMap((r, i) => (r.line.id ? [] : [i]));
    const worker = async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        if (stopped.current) return;
        update(i, { state: "searching" });
        for (;;) {
          try {
            const result = await wishlistApi.matchLine(lines[i], service);
            // Everything found starts ticked, unless it's already wished for.
            const picked = startsPicked(result);
            update(i, { state: "done", result, picked });
            break;
          } catch (e) {
            if (e instanceof SpotifyApiError && e.code === "rate_limited") {
              setNote(
                `${forPlaylist ? "Spotify" : "Deezer"} is busy: carrying on in a few seconds…`,
              );
              await sleep(BUSY_WAIT_MS);
              setNote(null);
              if (stopped.current) return;
              continue;
            }
            if (e instanceof SpotifyApiError && e.code === "quota_exceeded") {
              stopped.current = true;
              setNote(spotifyLimitText(e));
              // No more lookups today: every line still waiting can't be
              // checked either (they can still be added as written).
              setRows(
                (cur) =>
                  cur &&
                  cur.map((r) =>
                    r.state === "waiting" || r.state === "searching"
                      ? { ...r, state: "failed", picked: !forPlaylist }
                      : r,
                  ),
              );
            }
            update(i, { state: "failed", picked: !forPlaylist });
            break;
          }
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  }

  useEffect(() => {
    if (initial?.text) void find();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The user corrected a line (typo, artist and title the wrong way round, an
  // ID that's now known): look that one up again.
  async function relook(
    i: number,
    fix: Pick<TracklistLine, "artist" | "title" | "version">,
  ) {
    const row = rows?.[i];
    if (!row) return;
    const unknown = (v: string) => v.trim().toLowerCase() === "id";
    const line: TracklistLine = {
      ...row.line,
      ...fix,
      id:
        unknown(fix.artist) || unknown(fix.title) || /\bID\b/.test(fix.version),
    };
    if (line.id) {
      update(i, { line, state: "done", result: undefined, picked: true });
      return;
    }
    update(i, { line, state: "searching", result: undefined });
    try {
      const result = await wishlistApi.matchLine(line, service);
      update(i, {
        state: "done",
        result,
        picked: !!result.match && !result.wished,
      });
    } catch (e) {
      update(i, { state: "failed" });
      if (e instanceof SpotifyApiError) setNote(spotifyLimitText(e));
    }
  }

  const picks = rows?.filter((r) => r.picked && r.result?.match) ?? [];
  // IDs can be kept on the wishlist (with a link); a playlist leaves them out.
  const idPicks =
    link && !forPlaylist
      ? (rows?.filter((r) => r.picked && r.line.id) ?? [])
      : [];
  // Not on Spotify: can still go on the wishlist, as written.
  const unmatchedPicks = forPlaylist
    ? []
    : (rows?.filter(
        (r) =>
          r.picked &&
          !r.line.id &&
          // Not on Spotify, or Spotify couldn't be asked (e.g. its allowance
          // for the day is used up): either way, wished for as written.
          ((r.state === "done" && !r.result?.match) || r.state === "failed"),
      ) ?? []);
  const count = picks.length + idPicks.length + unmatchedPicks.length;
  const hasIds = rows?.some((r) => r.line.id) ?? false;
  const pending =
    rows?.filter((r) => r.state === "waiting" || r.state === "searching")
      .length ?? 0;
  const looked = rows?.filter((r) => !r.line.id).length ?? 0;

  // Lines Spotify couldn't check are still checked against the library and
  // wishlist by name (no Spotify needed), once the lookups have finished.
  const unchecked = rows?.filter((r) => r.state === "failed" && !r.local) ?? [];
  useEffect(() => {
    if (pending > 0 || !unchecked.length || !rows) return;
    const idx = unchecked.map((r) => rows.indexOf(r));
    setsApi
      .tracklistStatus(unchecked.map((r) => r.line))
      .then((st) =>
        setRows(
          (cur) =>
            cur &&
            cur.map((r, i) => {
              const k = idx.indexOf(i);
              return k < 0
                ? r
                : { ...r, local: st[k], picked: r.picked && !st[k].wished };
            }),
        ),
      )
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, unchecked.length]);

  async function add() {
    setAdding(true);
    setError(null);
    if (playlist) {
      try {
        // In set order; a track played twice goes in once.
        const uris = [...new Set(picks.map((r) => r.result!.match!.uri))];
        setMade(
          await spotify.createPlaylist(playlist.name, {
            description: playlist.description,
            uris,
          }),
        );
      } catch (e) {
        setError(
          spotifyLimitText(e) ?? (e instanceof Error ? e.message : String(e)),
        );
      } finally {
        setAdding(false);
      }
      return;
    }
    try {
      // Only the original on Spotify: wish for the remix (the original's
      // details, the line's version), not the original.
      const remixPicks = picks.filter(
        (r) => r.result!.kind === "original" && r.line.version,
      );
      const { added } = await wishlistApi.addMany(
        picks
          .filter((r) => !remixPicks.includes(r))
          .map((r) => r.result!.match!),
        {
          tracklist: name.trim() || "Pasted tracklist",
          ...(link ? { tracklist_url: link } : {}),
        },
        idPicks.map((r) => r.line),
        unmatchedPicks.map((r) => r.line),
        remixPicks.map((r) => ({
          track: r.result!.match!,
          version: r.line.version,
        })),
      );
      onAdded(added);
      onClose();
    } catch (e) {
      setError(spotifyLimitText(e) ?? String(e));
      setAdding(false);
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
        aria-label="Add a tracklist to your wishlist"
        className="flex h-[min(44rem,100%)] w-full max-w-3xl flex-col rounded-xl border border-border bg-background p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">
              {forPlaylist ? "Make a Spotify playlist" : "Add from a tracklist"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {forPlaylist
                ? `Each track is looked up on Spotify; untick any you don’t want. The playlist “${playlist!.name}” is made in your Spotify, in set order.`
                : "Paste a set’s tracklist, one track per line. Each one is looked up on Deezer; pick the ones you want."}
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

        {made ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <Check className="h-10 w-10 text-emerald-400" />
            <p className="text-sm">
              Made <b>{made.name}</b> in your Spotify with {made.total} tracks.
            </p>
            <div className="flex gap-2">
              <Button
                onClick={() =>
                  openInSpotify(`spotify:playlist:${made.id}`, made.url)
                }
              >
                Open in Spotify
              </Button>
              <Button variant="ghost" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        ) : rows === null ? (
          <>
            {/* Fixed-size panel: the paste form scrolls inside it (e.g. when
                the how-to is opened), the buttons stay put. */}
            <div className="-mx-1 flex min-h-0 flex-1 flex-col overflow-auto px-1">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Name (optional; taken from a 1001Tracklists paste)"
                className="mb-2"
              />
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="Link to the tracklist (optional), e.g. its 1001Tracklists page"
                className="mb-2"
              />
              <details className="mb-3 rounded-md border border-border/60 bg-card/40 px-3 py-2 text-sm">
                <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">
                  How to get a tracklist from 1001Tracklists
                </summary>
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
                  <li>
                    <button
                      type="button"
                      onClick={() => open1001({ target: { kind: "wishlist" } })}
                      className="text-sky-300 hover:underline"
                    >
                      Open 1001Tracklists
                    </button>{" "}
                    (it opens in its own window) and sign in. Copying a
                    tracklist needs a free account; you stay signed in.
                  </li>
                  <li>Open the set’s tracklist page.</li>
                  <li>
                    In the <b className="text-foreground">Tracklist Actions</b>{" "}
                    box on the left, click the{" "}
                    <b className="text-foreground">export tracklist</b> icon
                    (the last one, a floppy disk).
                  </li>
                  <li>
                    In{" "}
                    <b className="text-foreground">
                      Copy &amp; paste the tracklist text
                    </b>
                    , click <b className="text-foreground">Copy &amp; Close</b>.
                  </li>
                  <li>
                    Come back here and click{" "}
                    <b className="text-foreground">Paste from clipboard</b>. No
                    need to tidy it up.
                  </li>
                </ol>
                <p className="mt-2 text-xs text-muted-foreground">
                  The set’s name and link fill in by themselves. The link lets
                  you keep the IDs and check back later when they’re identified.
                  Lists from anywhere else work too: one “Artist - Title” per
                  line.
                </p>
              </details>
              <textarea
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={
                  "01. Artist - Title\n02. Artist - Title (Extended Mix)\n[12:34] Artist - Title [LABEL]\nID - ID"
                }
                className="min-h-[16rem] w-full flex-1 shrink-0 resize-none rounded-md border border-input bg-background p-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <div className="mt-2 flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    const clip = await readClipboard();
                    if (clip?.trim()) setText(clip);
                  }}
                >
                  <ClipboardPaste className="h-4 w-4" /> Paste from clipboard
                </Button>
              </div>
              {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
            </div>
            <div className="mt-4 flex shrink-0 justify-end gap-2">
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button onClick={() => void find()} disabled={!text.trim()}>
                <ListPlus className="h-4 w-4" /> Find tracks
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {pending
                  ? `Looking up ${looked - pending} of ${looked}…`
                  : `${rows.length} tracks · ${count} picked`}
              </span>
              {note && <span className="text-amber-300">{note}</span>}
            </div>
            {hasIds && !link && (
              <div className="mb-2 rounded-md border border-border bg-card/60 p-2 text-xs text-muted-foreground">
                To keep the unidentified tracks (IDs) and check back when
                they’re named, add the tracklist’s link:
                <Input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.1001tracklists.com/tracklist/…"
                  className="mt-1.5 h-8 text-xs"
                />
              </div>
            )}
            <ul className="min-h-0 flex-1 space-y-1 overflow-auto pr-1">
              {rows.map((r, i) => (
                <TracklistRow
                  key={i}
                  row={r}
                  canKeepIds={!!link && !forPlaylist}
                  forPlaylist={forPlaylist}
                  onToggle={() => update(i, { picked: !r.picked })}
                  onFix={(fix) => void relook(i, fix)}
                />
              ))}
            </ul>
            {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
            <div className="mt-4 flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  stopped.current = true;
                  setRows(null);
                  setNote(null);
                }}
              >
                Back
              </Button>
              <Button
                onClick={() => void add()}
                // Only once every line has been looked up.
                disabled={!count || adding || pending > 0}
              >
                {adding || pending > 0 ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                {pending > 0
                  ? `Looking up ${looked - pending} of ${looked}…`
                  : forPlaylist
                    ? `Create playlist with ${count || ""} tracks`
                    : `Add ${count || ""} to wishlist`}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function TracklistRow({
  row,
  forPlaylist = false,
  canKeepIds,
  onToggle,
  onFix,
}: {
  row: Row;
  forPlaylist?: boolean;
  canKeepIds: boolean;
  onToggle: () => void;
  onFix: (fix: Pick<TracklistLine, "artist" | "title" | "version">) => void;
}) {
  const { line, state, result } = row;
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <FixLine
        line={line}
        onCancel={() => setEditing(false)}
        onSave={(fix) => {
          setEditing(false);
          onFix(fix);
        }}
      />
    );
  }
  const m = result?.match;
  const pickable = line.id
    ? canKeepIds
    : m
      ? forPlaylist || !result?.wished
      : ((state === "done" && !!result) ||
          (state === "failed" && !row.local?.wished)) &&
        !forPlaylist; // added as written
  const status = line.id
    ? canKeepIds
      ? "ID: keep it to check back later"
      : "Unidentified (ID)"
    : state === "waiting"
      ? ""
      : state === "searching"
        ? "Looking up…"
        : state === "failed"
          ? row.local?.wished
            ? "Already on your wishlist"
            : forPlaylist
              ? "Couldn’t check Spotify"
              : row.local?.owned
                ? "Already in your library"
                : "Couldn’t check Deezer"
          : !m
            ? forPlaylist
              ? "Not found on Spotify"
              : "Not found on Deezer"
            : result?.wished
              ? "Already on your wishlist"
              : result?.owned
                ? "Already in your library"
                : result?.kind === "original"
                  ? forPlaylist
                    ? "Only the original found, not this version"
                    : "Only the original found: the remix is wished for"
                  : "";

  return (
    <li
      className={cn(
        "flex items-center gap-3 rounded-md px-2 py-1.5",
        pickable ? "hover:bg-accent/50" : "opacity-60",
      )}
    >
      <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
        {line.n}
      </span>
      <input
        type="checkbox"
        checked={row.picked && pickable}
        disabled={!pickable}
        onChange={onToggle}
        className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
        aria-label={`Add ${line.artist} - ${line.title}`}
      />
      <div className="w-56 min-w-0 shrink-0">
        <div className="truncate text-sm">
          {line.title}
          {line.version && (
            <span className="text-muted-foreground"> ({line.version})</span>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {line.artist}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {state === "searching" && (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
        )}
        {m && (
          <>
            {m.image ? (
              <img
                src={m.image}
                alt=""
                className="h-8 w-8 shrink-0 rounded object-cover"
              />
            ) : (
              <div className="h-8 w-8 shrink-0 rounded bg-muted" />
            )}
            <div className="min-w-0">
              <div className="truncate text-sm">
                {m.title}
                {m.version && (
                  <span className="text-muted-foreground"> ({m.version})</span>
                )}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {m.artist}
              </div>
            </div>
          </>
        )}
      </div>
      {status && (
        <div
          className={cn(
            "max-w-[11rem] shrink-0 text-right text-xs",
            result?.kind === "original" && !result.owned && !result.wished
              ? "text-amber-300"
              : "text-muted-foreground",
          )}
        >
          {status}
        </div>
      )}
      <button
        onClick={() => setEditing(true)}
        disabled={state === "searching"}
        title="Fix this line (artist, title, version) and look it up again"
        aria-label="Edit"
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

/** Edit one tracklist line in place: artist, title and version. */
function FixLine({
  line,
  onSave,
  onCancel,
}: {
  line: TracklistLine;
  onSave: (fix: Pick<TracklistLine, "artist" | "title" | "version">) => void;
  onCancel: () => void;
}) {
  const [artist, setArtist] = useState(line.artist);
  const [title, setTitle] = useState(line.title);
  const [version, setVersion] = useState(line.version);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (artist.trim() && title.trim())
      onSave({
        artist: artist.trim(),
        title: title.trim(),
        version: version.trim(),
      });
  };
  return (
    <li className="rounded-md border border-border bg-card/60 p-2">
      <form onSubmit={save} className="flex items-center gap-2">
        <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {line.n}
        </span>
        <Input
          autoFocus
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          placeholder="Artist"
          aria-label="Artist"
          className="h-8 text-sm"
        />
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title"
          aria-label="Title"
          className="h-8 text-sm"
        />
        <Input
          value={version}
          onChange={(e) => setVersion(e.target.value)}
          placeholder="Version (e.g. Extended Mix)"
          aria-label="Version"
          className="h-8 w-48 shrink-0 text-sm"
        />
        <button
          type="button"
          onClick={() => {
            setArtist(title);
            setTitle(artist);
          }}
          title="Swap artist and title"
          aria-label="Swap artist and title"
          className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ArrowLeftRight className="h-4 w-4" />
        </button>
        <Button
          type="submit"
          size="sm"
          disabled={!artist.trim() || !title.trim()}
        >
          Look up
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </form>
    </li>
  );
}
