// The renderer talks to the Python sidecar over loopback. The base URL is
// injected by the Electron preload (window.djAgent.apiBase); in a plain browser
// dev context we fall back to the dev port.
declare global {
  interface Window {
    djAgent?: {
      apiBase: string;
      apiToken: string;
      pickFolder?: () => Promise<string | null>;
      openSpotify?: (uri: string | null, url: string | null) => Promise<"app" | "web" | false>;
    };
  }
}

export interface SettingsStatus {
  library_path: string | null;
  staging_path: string | null;
  history_enabled: boolean;
  /** Onboarding step ids already done; an upgrade shows only the others. */
  onboarding_completed: string[];
}

// Outside Electron (the Vite dev server in a browser) talk to the dev sidecar.
const API_BASE = window.djAgent?.apiBase ?? "http://127.0.0.1:8766";
// Per-launch secret the sidecar requires on every request (see api/server.py).
const API_TOKEN = window.djAgent?.apiToken ?? "";
const AUTH = { "X-DJ-Agent-Token": API_TOKEN };
// For <audio>/<img> src URLs, which can't carry headers.
const withToken = (url: string) => `${url}&token=${encodeURIComponent(API_TOKEN)}`;

export interface LibraryRow {
  artist: string;
  title: string;
  version: string;
  album?: string;
  year?: string;
  format: string;
  size_mb: number | null;
  folder: string;
  file: string;
  path: string;
}

export interface LibraryResponse {
  configured: boolean;
  total: number;
  rows: LibraryRow[];
}

export interface StagingRow {
  name: string;
  path: string;
  artist: string;
  title: string;
  version: string | null;
  format: string;
  size_mb: number | null;
  mtime: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// On app launch the Python sidecar takes a moment to bind its port, so the first
// fetches get a connection error (fetch rejects with a TypeError). Retry those for
// up to ~60s — a packaged sidecar's FIRST launch can take ~20s while macOS
// Gatekeeper / Windows Defender scan it — but never retry a real HTTP error.
async function getJSON<T>(path: string, retries = 150, delay = 400): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${API_BASE}${path}`, { headers: AUTH });
      if (!res.ok) throw new Error(`${path} → ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      if (e instanceof TypeError && attempt < retries) {
        await sleep(delay);
        continue;
      }
      throw e;
    }
  }
}

async function sendJSON<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...AUTH },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// ---- Spotify ----------------------------------------------------------------

export interface SpotifyUser {
  id: string;
  display_name: string;
  image: string | null;
}

export interface SpotifyStatus {
  connected: boolean;
  user: SpotifyUser | null;
  /** Why the last sign-in didn't work: Spotify refused the account (not on the
      test allowlist), or the sign-in itself failed (detail = Spotify's reason). */
  problem?: "not_allowed" | "sign_in_failed";
  detail?: string;
}

export interface SpotifyPlaylist {
  id: string;
  name: string;
  owner: string | null;
  owned: boolean;
  collaborative: boolean;
  public: boolean | null;
  image: string | null;
  total: number;
  url: string | null;
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  artist: string;
  artists: string[];
  title: string;
  version: string;
  album: string | null;
  image: string | null;
  duration_ms: number | null;
  url: string | null;
  release_date?: string | null;
  isrc?: string | null;
  album_id?: string | null;
  /** Record label (from the album; filled in by the metadata scan). */
  label?: string | null;
  /** The library folder already has this track (same artist, title and version). */
  owned: boolean;
  added_at?: string | null;
}

/** A Spotify call that failed; `code` is "not_connected", "rate_limited" or "spotify_error". */
export class SpotifyApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string | null,
  ) {
    super(message);
  }
}

async function spotifyJSON<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body === undefined ? AUTH : { "Content-Type": "application/json", ...AUTH },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = `Spotify request failed (${res.status})`;
    let code: string | null = null;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : detail;
      code = j.code ?? null;
    } catch {
      /* no JSON body */
    }
    throw new SpotifyApiError(detail, res.status, code);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const enc = encodeURIComponent;

export const spotify = {
  status: () => getJSON<SpotifyStatus>("/api/spotify/status"),
  /** Returns the URL to open in the browser to sign in. */
  connect: () => spotifyJSON<{ auth_url: string }>("POST", "/api/spotify/connect"),
  disconnect: () => spotifyJSON<SpotifyStatus>("POST", "/api/spotify/disconnect"),
  playlists: () =>
    spotifyJSON<{ playlists: SpotifyPlaylist[] }>("GET", "/api/spotify/playlists").then(
      (r) => r.playlists,
    ),
  createPlaylist: (name: string) =>
    spotifyJSON<SpotifyPlaylist>("POST", "/api/spotify/playlists", { name }),
  removePlaylist: (id: string) =>
    spotifyJSON<void>("DELETE", `/api/spotify/playlists/${enc(id)}`),
  tracks: (id: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>("GET", `/api/spotify/playlists/${enc(id)}/items`).then(
      (r) => r.tracks,
    ),
  addTracks: (id: string, uris: string[]) =>
    spotifyJSON<void>("POST", `/api/spotify/playlists/${enc(id)}/items`, { uris }),
  removeTracks: (id: string, uris: string[]) =>
    spotifyJSON<void>("DELETE", `/api/spotify/playlists/${enc(id)}/items`, { uris }),
  search: (q: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>("GET", `/api/spotify/search?q=${enc(q)}`).then(
      (r) => r.tracks,
    ),
};

export const api = {
  health: () => getJSON<{ status: string }>("/api/health"),
  library: () => getJSON<LibraryResponse>("/api/library"),
  staging: () =>
    getJSON<{ configured: boolean; count: number; rows: StagingRow[]; error?: string }>(
      "/api/staging",
    ),
  audioUrl: (path: string) => withToken(`${API_BASE}/api/audio?path=${encodeURIComponent(path)}`),
  libraryArtUrl: (path: string) =>
    withToken(`${API_BASE}/api/library/art?path=${encodeURIComponent(path)}`),
  waveform: (path: string) =>
    getJSON<{ low: number[]; mid: number[]; high: number[] }>(
      `/api/waveform?path=${encodeURIComponent(path)}`,
    ),
  settings: () => getJSON<SettingsStatus>("/api/settings"),
  saveFolders: (folders: { library_path?: string; staging_path?: string }) =>
    sendJSON<SettingsStatus>("PUT", "/api/settings/folders", folders),
  completeOnboarding: (completed: string[]) =>
    sendJSON<SettingsStatus>("POST", "/api/settings/onboarding", { completed }),
  /** Opt in to (or out of) the local history. */
  setHistory: (enabled: boolean) =>
    sendJSON<SettingsStatus>("PUT", "/api/settings/history", { enabled }),
  folderPreview: (path: string) =>
    getJSON<{ tracks: number }>(`/api/folder-preview?path=${encodeURIComponent(path)}`),
  /** Note a play in the local history (stays on this machine). */
  recordPlay: (path: string) => sendJSON<void>("POST", "/api/history/played", { path }),
  pickFolder: () => window.djAgent?.pickFolder?.() ?? Promise.resolve(null),
};

// ---- Library metadata -------------------------------------------------------------

export type MetadataStatus = "suggested" | "confirmed" | "rejected" | "not_found";

export interface MetadataEntry {
  artist: string;
  title: string;
  version: string;
  status: MetadataStatus;
  /** "exact": the same cut; "original": only the original of a remix/edit was found. */
  match: "exact" | "original" | null;
  spotify: Omit<SpotifyTrack, "owned"> | null;
  candidates: Omit<SpotifyTrack, "owned">[];
  checked_at?: number;
  /** The user's own values, shown in preference to Spotify's. */
  edits?: MetadataEdits;
  /** Genres from MusicBrainz for the matched recording (by its ISRC). */
  genres?: { isrc: string; names: string[] };
}

export interface MetadataEdits {
  album?: string;
  release_date?: string;
  label?: string;
  genre?: string;
}

export interface ScanState {
  running: boolean;
  done: number;
  total: number;
  mode: "missing" | "all" | null;
  error: string | null;
  /** How this scan's lookups turned out. */
  results?: { suggested: number; not_found: number; genres: number };
}

export const metadata = {
  all: () =>
    getJSON<{ entries: Record<string, MetadataEntry>; scan: ScanState }>("/api/metadata"),
  scan: (mode: "missing" | "all") =>
    spotifyJSON<ScanState>("POST", "/api/metadata/scan", { mode }),
  stop: () => spotifyJSON<ScanState>("POST", "/api/metadata/scan/stop"),
  confirm: (path: string, choice: { uri?: string; track?: Omit<SpotifyTrack, "owned"> } = {}) =>
    spotifyJSON<MetadataEntry>("POST", "/api/metadata/confirm", { path, ...choice }),
  reject: (path: string) => spotifyJSON<MetadataEntry>("POST", "/api/metadata/reject", { path }),
  edit: (path: string, fields: MetadataEdits) =>
    spotifyJSON<MetadataEntry>("POST", "/api/metadata/edit", { path, fields }),
  /** Accept every suggestion that's the same cut (not "original version only"). */
  confirmExact: () => spotifyJSON<{ confirmed: number }>("POST", "/api/metadata/confirm-exact"),
};

/** Open a Spotify item in the Spotify app if it's installed, else the web player. */
export function openInSpotify(uri: string | null | undefined, url: string | null | undefined) {
  if (window.djAgent?.openSpotify) void window.djAgent.openSpotify(uri ?? null, url ?? null);
  else if (url) window.open(url, "_blank");
}
