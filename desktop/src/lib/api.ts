// The renderer talks to the Python sidecar over loopback. The base URL is
// injected by the Electron preload (window.djAgent.apiBase); in a plain browser
// dev context we fall back to the dev port.
declare global {
  interface Window {
    djAgent?: {
      apiBase: string;
      apiToken: string;
      pickFolder?: () => Promise<string | null>;
      openSpotify?: (
        uri: string | null,
        url: string | null,
      ) => Promise<"app" | "web" | false>;
      open1001?: (opts?: {
        query?: string;
        url?: string;
        signin?: boolean;
      }) => Promise<boolean>;
      setTracklistsBounds?: (
        b: { x: number; y: number; width: number; height: number } | null,
      ) => void;
      tracklistsNav?: (action: "back" | "forward" | "reload") => void;
      copyTracklist?: () => Promise<{
        text?: string;
        url?: string;
        lines?: number;
        error?: string;
      }>;
      onTracklistsState?: (cb: (s: TracklistsState) => void) => () => void;
      readClipboard?: () => Promise<string>;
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
const withToken = (url: string) =>
  `${url}&token=${encodeURIComponent(API_TOKEN)}`;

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
async function getJSON<T>(
  path: string,
  retries = 150,
  delay = 400,
): Promise<T> {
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

async function sendJSON<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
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
  /** Search, artists and releases work without connecting (the search proxy). */
  public_search?: boolean;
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
  /** Hidden from the app's lists by the user (nothing changes on Spotify). */
  hidden?: boolean;
}

export interface ArtistRef {
  id: string;
  name: string;
}

export interface SpotifyRelease {
  id: string;
  uri: string;
  name: string;
  /** How it relates to the artist: their album, single, or a release they appear on. */
  group: "album" | "single" | "appears_on" | "compilation";
  type: "album" | "single" | "compilation";
  release_date: string;
  year: string;
  total_tracks: number | null;
  image: string | null;
  artists: string[];
  artist_refs?: ArtistRef[];
  url: string | null;
  label?: string | null;
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  artist: string;
  artists: string[];
  artist_refs?: ArtistRef[];
  track_number?: number | null;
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

export interface SpotifyArtist {
  id: string;
  uri: string;
  name: string;
  image: string | null;
  url: string | null;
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

/** Friendly wording for Spotify's two "too many requests" cases, or null. */
export function spotifyLimitText(e: unknown): string | null {
  if (!(e instanceof SpotifyApiError)) return null;
  if (e.code === "quota_exceeded")
    return "This app has used up its Spotify allowance for now (Spotify limits test apps). It resets on its own; try again later.";
  if (e.code === "rate_limited")
    return "Spotify is busy. Try again in a moment.";
  return null;
}

async function spotifyJSON<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers:
      body === undefined
        ? AUTH
        : { "Content-Type": "application/json", ...AUTH },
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
  connect: () =>
    spotifyJSON<{ auth_url: string }>("POST", "/api/spotify/connect"),
  disconnect: () =>
    spotifyJSON<SpotifyStatus>("POST", "/api/spotify/disconnect"),
  playlists: () =>
    spotifyJSON<{ playlists: SpotifyPlaylist[] }>(
      "GET",
      "/api/spotify/playlists",
    ).then((r) => r.playlists),
  createPlaylist: (
    name: string,
    opts: { description?: string; uris?: string[] } = {},
  ) =>
    spotifyJSON<SpotifyPlaylist>("POST", "/api/spotify/playlists", {
      name,
      ...opts,
    }),
  removePlaylist: (id: string) =>
    spotifyJSON<void>("DELETE", `/api/spotify/playlists/${enc(id)}`),
  tracks: (id: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/spotify/playlists/${enc(id)}/items`,
    ).then((r) => r.tracks),
  addTracks: (id: string, uris: string[]) =>
    spotifyJSON<void>("POST", `/api/spotify/playlists/${enc(id)}/items`, {
      uris,
    }),
  removeTracks: (id: string, uris: string[]) =>
    spotifyJSON<void>("DELETE", `/api/spotify/playlists/${enc(id)}/items`, {
      uris,
    }),
  /** An artist and their releases in `groups` (default: albums and singles). */
  artist: (id: string, groups = "album,single") =>
    spotifyJSON<{
      artist: SpotifyArtist;
      /** The first page only: `more` says there are others (artistReleases). */
      releases: SpotifyRelease[];
      total_releases: number;
      more: boolean;
      /** Spotify limited release lists just now; the rest of the page is fine. */
      releases_unavailable?: boolean;
    }>("GET", `/api/spotify/artists/${enc(id)}?groups=${enc(groups)}`),
  /** The artist's popular songs (ranked by Spotify search; real top tracks are blocked). */
  artistTracks: (id: string, name: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/spotify/artists/${enc(id)}/tracks?name=${enc(name)}`,
    ).then((r) => r.tracks),
  artistReleases: (id: string, groups: string) =>
    spotifyJSON<{ releases: SpotifyRelease[] }>(
      "GET",
      `/api/spotify/artists/${enc(id)}/releases?groups=${enc(groups)}`,
    ).then((r) => r.releases),
  album: (id: string) =>
    spotifyJSON<{ album: SpotifyRelease; tracks: SpotifyTrack[] }>(
      "GET",
      `/api/spotify/albums/${enc(id)}`,
    ),
  /** Top artists and tracks for a partial query: the as-you-type preview. */
  preview: (q: string) =>
    spotifyJSON<{ artists: SpotifyArtist[]; tracks: SpotifyTrack[] }>(
      "GET",
      `/api/spotify/search/preview?q=${enc(q)}`,
    ),
  /** Up to 10 tracks per call (Spotify's limit); `offset` pages through more. */
  search: (q: string, offset = 0) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/spotify/search?q=${enc(q)}${offset ? `&offset=${offset}` : ""}`,
    ).then((r) => r.tracks),
};

export const api = {
  health: () => getJSON<{ status: string }>("/api/health"),
  /** Is a newer release out than this one? */
  update: (current: string) =>
    getJSON<{ available: boolean; version?: string; url?: string }>(
      `/api/update?current=${encodeURIComponent(current)}`,
    ),
  library: () => getJSON<LibraryResponse>("/api/library"),
  staging: () =>
    getJSON<{
      configured: boolean;
      count: number;
      rows: StagingRow[];
      error?: string;
    }>("/api/staging"),
  audioUrl: (path: string) =>
    withToken(`${API_BASE}/api/audio?path=${encodeURIComponent(path)}`),
  libraryArtUrl: (path: string) =>
    withToken(`${API_BASE}/api/library/art?path=${encodeURIComponent(path)}`),
  waveform: (path: string) =>
    getJSON<{ low: number[]; mid: number[]; high: number[] }>(
      `/api/waveform?path=${encodeURIComponent(path)}`,
    ),
  /** A fingerprint per folder that changes when tracks are added or removed. */
  folderChanges: () =>
    getJSON<{ library: string | null; staging: string | null }>(
      "/api/folders/changes",
    ),
  settings: () => getJSON<SettingsStatus>("/api/settings"),
  saveFolders: (folders: { library_path?: string; staging_path?: string }) =>
    sendJSON<SettingsStatus>("PUT", "/api/settings/folders", folders),
  completeOnboarding: (completed: string[]) =>
    sendJSON<SettingsStatus>("POST", "/api/settings/onboarding", { completed }),
  /** Opt in to (or out of) the local history. */
  setPlaylistHidden: (id: string, hidden: boolean) =>
    sendJSON<{ hidden_playlists: string[] }>(
      "PUT",
      "/api/settings/hidden-playlists",
      { id, hidden },
    ),
  setHistory: (enabled: boolean) =>
    sendJSON<SettingsStatus>("PUT", "/api/settings/history", { enabled }),
  folderPreview: (path: string) =>
    getJSON<{ tracks: number }>(
      `/api/folder-preview?path=${encodeURIComponent(path)}`,
    ),
  /** Note a play in the local history (stays on this machine). */
  recordPlay: (path: string) =>
    sendJSON<void>("POST", "/api/history/played", { path }),
  pickFolder: () => window.djAgent?.pickFolder?.() ?? Promise.resolve(null),
};

// ---- Library metadata -------------------------------------------------------------

export type MetadataStatus =
  "suggested" | "confirmed" | "rejected" | "not_found";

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
    getJSON<{ entries: Record<string, MetadataEntry>; scan: ScanState }>(
      "/api/metadata",
    ),
  scan: (mode: "missing" | "all") =>
    spotifyJSON<ScanState>("POST", "/api/metadata/scan", { mode }),
  stop: () => spotifyJSON<ScanState>("POST", "/api/metadata/scan/stop"),
  confirm: (
    path: string,
    choice: { uri?: string; track?: Omit<SpotifyTrack, "owned"> } = {},
  ) =>
    spotifyJSON<MetadataEntry>("POST", "/api/metadata/confirm", {
      path,
      ...choice,
    }),
  reject: (path: string) =>
    spotifyJSON<MetadataEntry>("POST", "/api/metadata/reject", { path }),
  edit: (path: string, fields: MetadataEdits) =>
    spotifyJSON<MetadataEntry>("POST", "/api/metadata/edit", { path, fields }),
  /** Accept every suggestion that's the same cut (not "original version only"). */
  confirmExact: () =>
    spotifyJSON<{ confirmed: number }>("POST", "/api/metadata/confirm-exact"),
};

/** Open a Spotify item in the Spotify app if it's installed, else the web player. */
export function openInSpotify(
  uri: string | null | undefined,
  url: string | null | undefined,
) {
  if (window.djAgent?.openSpotify)
    void window.djAgent.openSpotify(uri ?? null, url ?? null);
  else if (url) window.open(url, "_blank");
}

/** The in-app 1001Tracklists page, for its panel's toolbar. */
export interface TracklistsState {
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Signed in to 1001Tracklists (null until a page has said). */
  signedIn: boolean | null;
}

/** Opening the 1001Tracklists panel (App listens for this). */
export const OPEN_1001 = "dj-open-1001";

/** Open 1001Tracklists in the app's panel (signed in once, kept): search
 *  results for `query`, a page of the site (`url`), or where it was left.
 *  Outside the app, a web search within the site / the page in a new tab. */
/** Where the panel was opened from, so it can import a tracklist there. */
export type TracklistsTarget =
  { kind: "wishlist" } | { kind: "set"; setId: string; title: string };

export function open1001(
  opts: {
    query?: string;
    url?: string;
    signin?: boolean;
    target?: TracklistsTarget;
  } = {},
) {
  if (window.djAgent?.open1001) {
    const { target, ...where } = opts;
    void window.djAgent.open1001(where);
    window.dispatchEvent(
      new CustomEvent(OPEN_1001, { detail: target ?? null }),
    );
  } else if (opts.url) window.open(opts.url, "_blank");
  else
    window.open(
      `https://www.google.com/search?q=${encodeURIComponent(`site:1001tracklists.com ${opts.query ?? ""}`)}`,
      "_blank",
    );
}

/** A 1001Tracklists page (opened in the app's own window). */
export const isTracklistsUrl = (url: string | null | undefined) =>
  !!url && /^https:\/\/([\w-]+\.)*(1001tracklists\.com|1001\.tl)\//i.test(url);

/** The clipboard's text (after copying a tracklist), or null if unavailable. */
export async function readClipboard(): Promise<string | null> {
  try {
    if (window.djAgent?.readClipboard)
      return await window.djAgent.readClipboard();
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

// ---- Wishlist ----------------------------------------------------------------------

export interface WishArrival {
  folder: "staging" | "library";
  path: string;
  name: string;
  found_at: number;
}

export interface WishItem {
  uri: string;
  id: string;
  artist: string;
  artists: string[];
  title: string;
  version: string;
  album: string | null;
  image: string | null;
  url: string | null;
  added_at: number;
  /** A file in staging or the library that matches, waiting for the user to
   *  check it's the right track (or, once `got_at` is set, the confirmed one). */
  arrival?: WishArrival;
  /** When the user confirmed the arrival: they have it now. */
  got_at?: number;
  /** "id": an unidentified track from a tracklist (no Spotify track; `uri` is
   *  the app's own key), kept with the tracklist's link to check back on. */
  kind?: "id";
  /** An ID's place in the set, and its line as pasted. */
  position?: number;
  line?: string;
  /** Where it was added from, e.g. a Spotify playlist. */
  source: {
    playlist_id?: string;
    playlist_name?: string | null;
    search?: string;
    release_name?: string;
    /** The name given to a pasted tracklist, and its web page. */
    tracklist?: string;
    tracklist_url?: string;
  };
}

/** One track read from a pasted tracklist. `id`: an unidentified track. */
export interface TracklistLine {
  /** Its place in the set, from 1. */
  n: number;
  line: string;
  artist: string;
  title: string;
  version: string;
  id: boolean;
}

/** A tracklist line looked up on Spotify: the exact cut, else the original. */
export interface TracklistMatch {
  match: SpotifyTrack | null;
  kind: "exact" | "original" | null;
  owned: boolean;
  wished: boolean;
}

export const wishlistApi = {
  all: () =>
    getJSON<{ items: WishItem[] }>("/api/wishlist").then((r) => r.items),
  add: (
    track: Omit<SpotifyTrack, "owned"> & { owned?: boolean },
    source: WishItem["source"],
  ) =>
    spotifyJSON<{ item: WishItem; added: boolean }>("POST", "/api/wishlist", {
      track,
      source,
    }),
  remove: (uri: string) =>
    spotifyJSON<{ removed: string }>("POST", "/api/wishlist/remove", { uri }),
  /** The tracks in a pasted tracklist, the first web link in it, and the
   *  set's name if the paste starts with one (as 1001Tracklists copies do). */
  parseTracklist: (text: string) =>
    sendJSON<{
      tracks: TracklistLine[];
      url: string | null;
      title: string | null;
    }>("POST", "/api/wishlist/tracklist/parse", { text }),
  matchLine: (t: TracklistLine) =>
    spotifyJSON<TracklistMatch>("POST", "/api/wishlist/tracklist/match", {
      artist: t.artist,
      title: t.title,
      version: t.version,
    }),
  /** Spotify tracks, plus IDs to keep (these need `source.tracklist_url`). */
  addMany: (
    tracks: SpotifyTrack[],
    source: WishItem["source"],
    ids: TracklistLine[] = [],
  ) =>
    spotifyJSON<{ added: number }>("POST", "/api/wishlist/bulk", {
      tracks,
      ids,
      source,
    }),
  /** The arrived file is the right track. */
  confirm: (uri: string) =>
    spotifyJSON<{ item: WishItem }>("POST", "/api/wishlist/confirm", { uri }),
  /** The arrived file isn't the right track; it won't be matched again. */
  reject: (uri: string) =>
    spotifyJSON<{ item: WishItem }>("POST", "/api/wishlist/reject", { uri }),
};

/** A wish whose track has turned up and hasn't been reviewed yet. */
export const awaitingReview = (i: WishItem) => !!i.arrival && !i.got_at;

/** A saved YouTube / SoundCloud set (see dj_agent/sets.py). */
export interface SavedSet {
  id: string;
  platform: "youtube" | "soundcloud";
  key: string;
  url: string;
  title: string;
  author: string | null;
  image: string | null;
  /** The site's own embeddable player, or null if it can't be embedded. */
  embed: string | null;
  added_at: number;
  tracklist: (TracklistLine & { at: number | null })[] | null;
  tracklist_text: string | null;
  tracklist_url: string | null;
  /** Where the tracklist came from: pasted, or the YouTube video's chapters. */
  tracklist_source?:
    "pasted" | "youtube" | "youtube_comment" | "soundcloud" | null;
  /** Its page has been looked at for a tracklist (so don't look every time). */
  tracklist_checked?: boolean;
  favorite?: boolean;
  /** Where the user got to (seconds), to resume from. */
  position?: number;
}

/** A YouTube video found by searching (to save as a set). */
export interface YouTubeResult {
  id: string;
  title: string;
  channel: string | null;
  image: string | null;
  published: string | null;
  url: string;
}

/** "For you": the user's artists and sets of theirs not yet saved. */
export interface ForYou {
  artists: { name: string; pinned: boolean; score?: number }[];
  rows: { artist: string; sets: YouTubeResult[] }[];
  /** Artists still to be looked up (YouTube search is limited per day). */
  waiting: number;
  preferences: { pinned: string[]; hidden: string[] };
}

export const setsApi = {
  forYou: () => getJSON<ForYou>("/api/sets/for-you"),
  artist: (name: string, action: "pin" | "unpin" | "hide" | "unhide") =>
    sendJSON<{ pinned: string[]; hidden: string[] }>(
      "POST",
      "/api/sets/for-you/artist",
      { name, action },
    ),
  dismiss: (id: string) =>
    sendJSON<void>("POST", "/api/sets/for-you/dismiss", { id }),
  /** A set's details and player without saving it (to listen first). */
  preview: async (url: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/preview?url=${encodeURIComponent(url)}`,
      { headers: AUTH },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(body.detail ?? `couldn't open (${res.status})`);
    return body as { set: SavedSet; saved: string | null };
  },
  /** YouTube videos for a search; throws with the reason (busy, offline…). */
  search: async (q: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/search?q=${encodeURIComponent(q)}`,
      { headers: AUTH },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(
        res.status === 429
          ? "YouTube search is busy right now (it has a small daily allowance). Try again later, or paste a link."
          : (body.detail ?? `search failed (${res.status})`),
      );
    return (body as { items: YouTubeResult[] }).items;
  },
  all: () => getJSON<{ sets: SavedSet[] }>("/api/sets").then((r) => r.sets),
  /** Save a set; throws with the server's reason (not a set link, private…). */
  add: async (url: string) => {
    const res = await fetch(`${API_BASE}/api/sets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify({ url }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(body.detail ?? `couldn't save (${res.status})`);
    return body as { set: SavedSet; added: boolean };
  },
  setTracklist: (id: string, text: string, url: string | null) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/tracklist`,
      { text, url },
    ).then((r) => r.set),
  remove: (id: string) =>
    sendJSON<void>("DELETE", `/api/sets/${encodeURIComponent(id)}`),
  savePosition: (id: string, at: number) =>
    sendJSON<void>("PUT", `/api/sets/${encodeURIComponent(id)}/position`, {
      at,
    }),
  favorite: (id: string, favorite: boolean) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/favorite`,
      { favorite },
    ).then((r) => r.set),
  /** Fill a YouTube set's tracklist from its chapters; throws with the reason. */
  chapters: async (id: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/${encodeURIComponent(id)}/chapters`,
      { method: "POST", headers: AUTH },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(body.detail ?? `couldn't get chapters (${res.status})`);
    return (body as { set: SavedSet }).set;
  },
};
