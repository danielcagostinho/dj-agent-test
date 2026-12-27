// The staging feature's calls to the sidecar (the shared helpers are in lib/http.ts).
import { CatalogueTrack } from "@/features/catalogue/api";
import { API_BASE, AUTH, getJSON } from "@/lib/http";

// ---- Staging: check, tag and approve a download ---------------------------------------

export interface StagingDetails {
  artist: string;
  title: string;
  version: string;
  genre: string;
}

/** A download's track on Deezer, with its release's label, year and genres. */
export interface StagingMatch {
  match: CatalogueTrack | null;
  kind: "exact" | "original" | null;
  label: string | null;
  year: string;
  genres: string[];
}

export const stagingApi = {
  suggestion: (path: string) =>
    getJSON<StagingDetails>(
      `/api/staging/suggestion?path=${encodeURIComponent(path)}`,
    ),
  match: (d: { artist: string; title: string; version: string }) =>
    getJSON<StagingMatch>(
      `/api/staging/match?artist=${encodeURIComponent(d.artist)}&title=${encodeURIComponent(
        d.title,
      )}&version=${encodeURIComponent(d.version)}`,
    ),
  /** Tag, rename and move into the library (after a quality check). */
  approve: async (body: {
    path: string;
    artist: string;
    title: string;
    version: string;
    genre: string;
    album: string;
    year: string;
    match: CatalogueTrack | null;
    match_kind: string;
  }) => {
    const res = await fetch(`${API_BASE}/api/staging/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail ?? `failed (${res.status})`);
    return data as { to: string; name: string };
  },
};
