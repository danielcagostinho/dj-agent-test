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
  /** A download the user started for this wish, and how it's going in slskd. */
  download?: {
    name: string;
    at: number;
    state: "queued" | "downloading" | "done" | "failed" | "unknown";
    percent?: number;
    reason?: string;
  };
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
  running: boolean;
  /** Signed in to the Soulseek network. */
  connected: boolean;
  error: string | null;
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
  /** `uri`: the wish it's for, whose row then shows the download. */
  download: (r: SoulseekResult, uri?: string) =>
    slskdJSON<{ queued: boolean }>("POST", "/api/soulseek/download", {
      username: r.username,
      filename: r.filename,
      size: r.size,
      uri: uri ?? null,
      // Chosen though it wasn't recognised: learnt as a name for the wish.
      picked_other: !r.match,
    }),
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
