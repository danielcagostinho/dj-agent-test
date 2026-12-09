// The renderer talks to the Python sidecar over loopback. The base URL is
// injected by the Electron preload (window.djAgent.apiBase); in a plain browser
// dev context we fall back to the dev port.
declare global {
  interface Window {
    djAgent?: {
      apiBase: string;
      apiToken: string;
      pickFolder?: () => Promise<string | null>;
    };
  }
}

export interface SettingsStatus {
  library_path: string | null;
  staging_path: string | null;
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
  return res.json() as Promise<T>;
}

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
  folderPreview: (path: string) =>
    getJSON<{ tracks: number }>(`/api/folder-preview?path=${encodeURIComponent(path)}`),
  pickFolder: () => window.djAgent?.pickFolder?.() ?? Promise.resolve(null),
};
