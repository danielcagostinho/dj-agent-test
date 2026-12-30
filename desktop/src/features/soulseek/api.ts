// The soulseek feature's calls to the sidecar (the shared helpers are in lib/http.ts).
import { API_BASE, AUTH } from "@/lib/http";

// ---- Soulseek (feature flag "soulseek") -----------------------------------------------

/** A file a Soulseek peer offers; `match`: the wished-for track. */
export interface SoulseekResult {
  username: string;
  filename: string;
  name: string;
  folder: string;
  size: number;
  size_mb: number;
  format: string;
  bitrate: number | null;
  free_slot: boolean;
  speed_kbs: number;
  queue: number;
  match: boolean;
  /** Not in this search: seen in an earlier one (when, seconds). Its peer may
   *  be offline; a download waits in slskd until they're back. */
  earlier?: number;
}

/** A wish on Soulseek: watched (checked daily), and what the last check found. */
export interface SoulseekFind {
  watched?: boolean;
  checked_at?: number;
  /** When it was first found (seconds); announced once. */
  found_at?: number;
  /** Matching files at the last check (0: none online then). */
  count?: number;
  best?: string;
}

/** The app's own slskd: who it's signed in as, and whether it's up. */
export interface SoulseekStatus {
  signed_in_as: string | null;
  /** The folder shared with other Soulseek users (null: nothing; some
   *  people then refuse to send). */
  sharing: string | null;
  /** Where downloads are saved: a chosen folder, or null for Staging. */
  downloads: string | null;
  /** Keep the sharer's folders (else just the file). */
  keep_folders: boolean;
  /** Users whose files are never offered (lowercased). */
  blocked: string[];
  running: boolean;
  /** Signed in to the Soulseek network. */
  connected: boolean;
  error: string | null;
}

/** The track a download is meant to be. */
export interface DownloadWant {
  artist: string;
  title: string;
  version: string;
  /** The wish it is, if on the wishlist. */
  uri?: string;
  /** The saved set it was found from. */
  setId?: string;
  /** A stuck download this one takes the place of: the first file downloaded
   *  cancels it. */
  replacing?: { id: string; username: string; filename: string };
}

/** One track of a "Download set" search: its best file once found. */
export interface SetSearchTrack {
  state: "waiting" | "searching" | "done" | "failed" | "cancelled";
  /** The file to get (null: nobody online has this track in a good format). */
  best?: SoulseekResult | null;
  /** Files found that are this track. */
  count?: number;
  /** Nobody had the acapella: `best` is its original. */
  instead?: "original";
  /** Nobody has the acapella, and you already have its original. */
  have_original?: boolean;
}

/** A download started in the app, followed into Staging and the library. */
export interface Transfer {
  id: string;
  username: string;
  filename: string;
  /** The file's name at the peer. */
  name: string;
  size: number;
  artist: string;
  title: string;
  version: string;
  uri: string | null;
  set_id: string | null;
  started_at: number;
  /** In slskd: queued / downloading / failed / done (being moved in); then
   *  arrived (in Staging at `path`), approved (in the library), or gone
   *  (removed from Staging by hand). */
  state:
    | "queued"
    | "downloading"
    | "done"
    | "failed"
    | "unknown"
    | "arrived"
    | "approved"
    | "gone";
  percent?: number;
  /** Waiting or stalled for a while: offer another file, or Cancel. */
  stuck?: boolean;
  /** Where it is in the peer's queue, while waiting. */
  queue_place?: number;
  reason?: string;
  path?: string;
  landed_at?: number;
  library_path?: string;
  approved_at?: number;
}

/** Open the Downloads panel. */
export const OPEN_DOWNLOADS = "dj-open-downloads";
export function openDownloads() {
  window.dispatchEvent(new Event(OPEN_DOWNLOADS));
}

async function slskdJSON<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...AUTH },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail ?? `failed (${res.status})`);
  return data as T;
}

export const soulseekApi = {
  status: () => slskdJSON<SoulseekStatus>("GET", "/api/soulseek/status"),
  signIn: (username: string, password: string) =>
    slskdJSON<SoulseekStatus>("PUT", "/api/soulseek/settings", {
      username,
      password,
    }),
  share: (folder: string | null) =>
    slskdJSON<SoulseekStatus>("PUT", "/api/soulseek/share", { folder }),
  signOut: () => slskdJSON<SoulseekStatus>("DELETE", "/api/soulseek/settings"),
  setDownloads: (folder: string | null, keep_folders: boolean) =>
    slskdJSON<SoulseekStatus>("PUT", "/api/soulseek/downloads", {
      folder,
      keep_folders,
    }),
  /** Watch a track that may not be on the wishlist: it's added (from Deezer
   *  if it's there, else as written). Returns its wish's uri. */
  watchTrack: (want: DownloadWant, source?: Record<string, unknown>) =>
    slskdJSON<{ uri: string; found: SoulseekFind }>(
      "POST",
      "/api/soulseek/watch-track",
      {
        artist: want.artist,
        title: want.title,
        version: want.version,
        source: source ?? null,
      },
    ),
  /** Block a user (their files are left out everywhere) or unblock them. */
  block: (username: string, blocked: boolean) =>
    slskdJSON<{ blocked: string[] }>("PUT", "/api/soulseek/blocked", {
      username,
      blocked,
    }).then((r) => r.blocked),
  watch: (uri: string, on: boolean) =>
    slskdJSON<SoulseekFind>("PUT", "/api/soulseek/watch", { uri, on }),
  searchState: (id: string) =>
    slskdJSON<{ complete: boolean; responses: number; files: number }>(
      "GET",
      `/api/soulseek/search/${encodeURIComponent(id)}`,
    ),
  /** Stop a search and get what came in, the wished-for track first. */
  finish: (
    id: string,
    want: { artist: string; title: string; version: string },
  ) =>
    slskdJSON<{ results: SoulseekResult[] }>(
      "POST",
      `/api/soulseek/search/${encodeURIComponent(id)}/finish`,
      want,
    ).then((r) => r.results),
  /** `want`: the track it's meant to be (`uri`: its wish, whose row then
   *  shows the download; `setId`: the saved set it was found from). */
  download: (r: SoulseekResult, want: DownloadWant) =>
    slskdJSON<{ queued: boolean }>("POST", "/api/soulseek/download", {
      username: r.username,
      filename: r.filename,
      size: r.size,
      uri: want.uri ?? null,
      // Chosen though it wasn't recognised: learnt as a name for the wish.
      picked_other: !r.match,
      artist: want.artist,
      title: want.title,
      version: want.version,
      set_id: want.setId ?? null,
      replaces: want.replacing?.id ?? null,
    }),
  /** Find the best file for each track, in the background (searches only). */
  setSearch: (tracks: DownloadWant[]) =>
    slskdJSON<{ id: string }>("POST", "/api/soulseek/set-search", {
      tracks: tracks.map((t) => ({
        artist: t.artist,
        title: t.title,
        version: t.version,
        uri: t.uri ?? "",
      })),
    }).then((r) => r.id),
  setSearchState: (id: string) =>
    slskdJSON<{
      done: boolean;
      /** Waiting for Soulseek to log in again. */
      paused?: boolean;
      tracks: SetSearchTrack[];
    }>("GET", `/api/soulseek/set-search/${encodeURIComponent(id)}`),
  stopSetSearch: (id: string) =>
    slskdJSON<unknown>(
      "DELETE",
      `/api/soulseek/set-search/${encodeURIComponent(id)}`,
    ),
  /** The last hour's search for this track, if any (shown instead of a new one). */
  cached: (want: DownloadWant) =>
    slskdJSON<{ results: SoulseekResult[] | null; at: number | null }>(
      "GET",
      `/api/soulseek/cached?${new URLSearchParams({
        artist: want.artist,
        title: want.title,
        version: want.version,
        uri: want.uri ?? "",
      })}`,
    ),
  /** Downloads started in the app, newest first (the Downloads panel). */
  transfers: () =>
    slskdJSON<{ downloads: Transfer[] }>("GET", "/api/soulseek/transfers").then(
      (r) => r.downloads,
    ),
  /** Take one off the Downloads panel (the file stays where it is). */
  /** Stop a download in Soulseek and take it off the list. */
  cancelTransfer: (id: string) =>
    slskdJSON<unknown>(
      "POST",
      `/api/soulseek/transfers/${encodeURIComponent(id)}/cancel`,
    ),
  dismissTransfer: (id: string) =>
    slskdJSON<unknown>(
      "DELETE",
      `/api/soulseek/transfers/${encodeURIComponent(id)}`,
    ),
  /** Start a search in slskd; open it with `openSoulseek(id)`. */
  search: (want: { artist: string; title: string; version: string }) =>
    slskdJSON<{ id: string }>("POST", "/api/soulseek/search", want).then(
      (r) => r.id,
    ),
};

/** Show the Soulseek page (a search there, if given). */
export const OPEN_SOULSEEK = "dj-open-soulseek";
export function openSoulseek(searchId?: string) {
  window.dispatchEvent(
    new CustomEvent(OPEN_SOULSEEK, { detail: searchId ?? null }),
  );
}
