import type { TracklistsState } from "@/features/tracklists/api";

// The renderer talks to the Python sidecar over loopback. The base URL is
// injected by the Electron preload (window.djAgent.apiBase); in a plain browser
// dev context we fall back to the dev port.
declare global {
  interface Window {
    djAgent?: {
      apiBase: string;
      apiToken: string;
      pickFolder?: () => Promise<string | null>;
      showLog?: (which: "soulseek" | "app") => Promise<boolean>;
      pickRekordboxXml?: () => Promise<string | null>;
      openLink?: (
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
      trashStagingFile?: (path: string) => Promise<boolean>;
      trashLibraryFile?: (path: string) => Promise<boolean>;
      updateReady?: () => Promise<string | null>;
      onUpdateReady?: (cb: (version: string) => void) => () => void;
      installUpdate?: () => Promise<boolean>;
      updateRequired?: () => Promise<string | null>;
      onUpdateRequired?: (cb: (version: string | null) => void) => () => void;
      openSoulseek?: (opts?: {
        searchId?: string;
      }) => Promise<{ ok?: boolean; error?: string }>;
      setSoulseekBounds?: (
        b: { x: number; y: number; width: number; height: number } | null,
      ) => void;
    };
  }
}

// Outside Electron (the Vite dev server in a browser) talk to the dev sidecar.
export const API_BASE = window.djAgent?.apiBase ?? "http://127.0.0.1:8766";
// Per-launch secret the sidecar requires on every request (see api/server.py).
export const API_TOKEN = window.djAgent?.apiToken ?? "";
export const AUTH = { "X-DJ-Agent-Token": API_TOKEN };
// For <audio>/<img> src URLs, which can't carry headers.
export const withToken = (url: string) =>
  `${url}&token=${encodeURIComponent(API_TOKEN)}`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// On app launch the Python sidecar takes a moment to bind its port, so the first
// fetches get a connection error (fetch rejects with a TypeError). Retry those for
// up to ~60s — a packaged sidecar's FIRST launch can take ~20s while macOS
// Gatekeeper / Windows Defender scan it — but never retry a real HTTP error.
export async function getJSON<T>(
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

export async function sendJSON<T>(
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

export const enc = encodeURIComponent;
