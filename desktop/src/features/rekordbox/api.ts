// Rekordbox: the user's exported collection XML, which the sidecar compares
// with the library (read-only; Rekordbox's own database is never opened).
import { API_BASE, AUTH, getJSON } from "@/lib/http";

export interface RekordboxStatus {
  /** The chosen export, or null if none. */
  path: string | null;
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
  pick: () =>
    window.djAgent?.pickRekordboxXml?.() ?? Promise.resolve(null),
};
