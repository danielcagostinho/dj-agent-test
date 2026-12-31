// Rekordbox: the user's exported collection XML, which the sidecar compares
// with the library (read-only; Rekordbox's own database is never opened).
import { API_BASE, AUTH, getJSON, sendJSON } from "@/lib/http";

/** The app's playlists file for Rekordbox to import (its own file). */
export interface RekordboxImport {
  path: string;
  /** When it was last written (seconds), or null if never. */
  written_at: number | null;
  /** Saved sets sent to Rekordbox, each a playlist. */
  sets: string[];
  /** Crates sent to Rekordbox: one playlist each, its sets' tracks once. */
  crates?: string[];
  /** Sent sets keep the tracks you don't have yet and IDs, as placeholders. */
  missing: boolean;
  /** Cue points for tracks new to Rekordbox, as chosen. */
  cues: CuePrefs;
  /** Finding cues in the background (the file is written again after). */
  cue_scan: { running: boolean; done: number; total: number };
  /** Tracks given cues (only right after writing). */
  cued?: number;
  /** What was written (only right after writing); `missing` and `ids` of
   *  `tracks` are placeholders, `cued` tracks have cues. */
  set_names?: Record<string, string>;
  playlists?: {
    name: string;
    tracks: number;
    missing: number;
    ids: number;
    cued: number;
  }[];
}

export type CueKind = "start" | "groove" | "buildup" | "drop" | "outro";
export type CueColour =
  "pink" | "red" | "orange" | "yellow" | "green" | "aqua" | "blue" | "purple";

export interface CuePrefs {
  on: boolean;
  /** Bars before each drop for its build-up cue. */
  buildup_bars: 4 | 8 | 16 | 32;
  kinds: Record<CueKind, { on: boolean; colour: CueColour }>;
}

/** Rekordbox's hot cue colours (as dj_agent/cues.py writes them). */
export const CUE_COLOURS: Record<CueColour, string> = {
  pink: "rgb(255,55,111)",
  red: "rgb(230,40,40)",
  orange: "rgb(224,100,27)",
  yellow: "rgb(195,175,4)",
  green: "rgb(40,226,20)",
  aqua: "rgb(48,210,110)",
  blue: "rgb(48,90,255)",
  purple: "rgb(170,114,255)",
};

export interface RekordboxStatus {
  /** The chosen export, or null if none. */
  path: string | null;
  import: RekordboxImport;
  /** When the export was made (the file's time, seconds). */
  exported_at?: number;
  tracks?: number;
  /** Tracks in the export whose file isn't there any more (first 500). */
  missing?: string[];
  /** Why the export couldn't be read, if it couldn't. */
  error?: string | null;
}

export const rekordboxApi = {
  status: () => getJSON<RekordboxStatus>("/api/rekordbox"),
  /** Choose the export (it's checked first), or forget it with null. */
  setExport: async (path: string | null) => {
    const res = await fetch(`${API_BASE}/api/settings/rekordbox`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify({ path }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.detail ?? `failed (${res.status})`);
    }
  },
  /** Write (again) the playlists file: Not in Rekordbox, and sets sent. */
  writeImport: () => sendJSON<RekordboxImport>("POST", "/api/rekordbox/import"),
  /** Send a saved set to Rekordbox as a playlist (or stop); writes the file. */
  sendSet: (setId: string, on: boolean) =>
    sendJSON<RekordboxImport>(
      "PUT",
      `/api/rekordbox/sets/${encodeURIComponent(setId)}`,
      { on },
    ),
  /** Send a crate to Rekordbox as one playlist (or stop); writes the file. */
  sendCrate: (crateId: string, on: boolean) =>
    sendJSON<RekordboxImport>(
      "PUT",
      `/api/rekordbox/crates/${encodeURIComponent(crateId)}`,
      { on },
    ),
  /** Sent sets keep the tracks you don't have yet, or leave them out;
   *  writes the file again. */
  setMissing: (on: boolean) =>
    sendJSON<RekordboxImport>("PUT", "/api/settings/rekordbox/missing", { on }),
  /** Which cue points go on tracks new to Rekordbox; writes the file again. */
  setCues: (prefs: CuePrefs) =>
    sendJSON<RekordboxImport>("PUT", "/api/settings/rekordbox/cues", prefs),
  pick: () => window.djAgent?.pickRekordboxXml?.() ?? Promise.resolve(null),
};
