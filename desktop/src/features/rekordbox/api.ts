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
  /** Sent sets keep the tracks you don't have yet and IDs, as placeholders. */
  missing: boolean;
  /** What was written (only right after writing); `missing` and `ids` of
   *  `tracks` are placeholders. */
  playlists?: { name: string; tracks: number; missing: number; ids: number }[];
}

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
  /** Sent sets keep the tracks you don't have yet, or leave them out;
   *  writes the file again. */
  setMissing: (on: boolean) =>
    sendJSON<RekordboxImport>("PUT", "/api/settings/rekordbox/missing", { on }),
  pick: () => window.djAgent?.pickRekordboxXml?.() ?? Promise.resolve(null),
};
