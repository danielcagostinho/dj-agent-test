// The app's core calls to the sidecar: health and updates, settings and
// folders, the library and staging lists, audio and art URLs. Each feature's
// own calls are in its folder (features/<name>/api.ts); the shared request
// helpers in lib/http.ts.
import { API_BASE, getJSON, sendJSON, withToken } from "@/lib/http";

export interface SettingsStatus {
  library_path: string | null;
  staging_path: string | null;
  history_enabled: boolean;
  /** Onboarding step ids already done; an upgrade shows only the others. */
  onboarding_completed: string[];
  /** Feature flags (Settings → Experimental), e.g. { soulseek: true }. */
  features?: Record<string, boolean>;
  /** What Find on Soulseek recommends first: a format, and Extended Mixes. */
  preferred_format?: DownloadFormat;
  prefer_extended?: boolean;
  /** Rekordbox's exported collection (Settings → Rekordbox). */
  rekordbox_xml?: string | null;
}

/** A format downloads can be preferred in: any lossless, one of them, or MP3 320. */
export type DownloadFormat = "lossless" | "flac" | "wav" | "aiff" | "mp3";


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
  /** From the file's tags, else estimated from the audio (see `estimated`). */
  bpm?: number | null;
  /** Camelot code, e.g. "8A". */
  key?: string | null;
  /** Which of bpm/key are estimates (the file's tags don't say). */
  estimated?: ("bpm" | "key")[];
  /** In the user's Rekordbox export: at this path ("in"), the same track at
   *  another path ("moved"), or not at all ("out"). Absent without an export. */
  rekordbox?: "in" | "moved" | "out";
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
  /** When the app moved it in from Soulseek (seconds), if it did. */
  soulseek_at?: number | null;
  /** Copies of the same song share a group number; the best copy is marked. */
  dup_group?: number | null;
  dup_best?: boolean;
  /** The library already has this song (same version). */
  in_library?: boolean;
}


export const api = {
  health: () => getJSON<{ status: string }>("/api/health"),
  /** Is a newer release out than this one? */
  update: (current: string) =>
    getJSON<{ available: boolean; version?: string; url?: string }>(
      `/api/update?current=${encodeURIComponent(current)}`,
    ),
  library: () => getJSON<LibraryResponse>("/api/library"),
  /** The background BPM/key analysis of files without those tags. */
  libraryAnalysis: () =>
    getJSON<{ running: boolean; done: number; total: number }>(
      "/api/library/analysis",
    ),
  staging: () =>
    getJSON<{
      configured: boolean;
      /** The staging folder's path. */
      staging?: string;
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
  setFeature: (name: string, on: boolean) =>
    sendJSON<SettingsStatus>("PUT", "/api/settings/features", { name, on }),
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
  setDownloadPrefs: (prefs: { format?: DownloadFormat; extended?: boolean }) =>
    sendJSON<SettingsStatus>("PUT", "/api/settings/downloads", prefs),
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
