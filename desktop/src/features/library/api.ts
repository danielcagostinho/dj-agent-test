// The library feature's calls to the sidecar (the shared helpers are in lib/http.ts).
import { type CatalogueTrack, catalogueJSON } from "@/features/catalogue/api";
import { API_BASE, AUTH, getJSON, sendJSON } from "@/lib/http";
import type { StagingDetails } from "@/features/staging/api";
import type { StagingForm } from "@/features/staging/StagingEditor";
import { approveBody } from "@/features/staging/approve";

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
  spotify: Omit<CatalogueTrack, "owned"> | null;
  candidates: Omit<CatalogueTrack, "owned">[];
  checked_at?: number;
  /** The user's own values, shown in preference to the catalogue's. */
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
    catalogueJSON<ScanState>("POST", "/api/metadata/scan", { mode }),
  stop: () => catalogueJSON<ScanState>("POST", "/api/metadata/scan/stop"),
  confirm: (
    path: string,
    choice: { uri?: string; track?: Omit<CatalogueTrack, "owned"> } = {},
  ) =>
    catalogueJSON<MetadataEntry>("POST", "/api/metadata/confirm", {
      path,
      ...choice,
    }),
  reject: (path: string) =>
    catalogueJSON<MetadataEntry>("POST", "/api/metadata/reject", { path }),
  edit: (path: string, fields: MetadataEdits) =>
    catalogueJSON<MetadataEntry>("POST", "/api/metadata/edit", {
      path,
      fields,
    }),
  /** Accept every suggestion that's the same cut (not "original version only"). */
  confirmExact: () =>
    catalogueJSON<{ confirmed: number }>("POST", "/api/metadata/confirm-exact"),
};

// ---- Quality check -------------------------------------------------------------

/** What a file's frequency cutoff says about its real quality. */
export interface QualityReport {
  cutoff_khz: number;
  verdict: "full" | "high" | "medium" | "low" | "unreadable";
  /** "lossless", "lossy source", "~320", "~256", "~192", "~128 or lower" */
  estimated: string;
  suspect: boolean;
  format: string;
  lossless_container: boolean;
  note: string;
}

/** A spectrogram to draw: width × height bytes (row 0 = highest frequency). */
export interface Spectrogram {
  width: number;
  height: number;
  data: string;
  max_hz: number;
  seconds: number;
  report: QualityReport;
}

export const qualityApi = {
  one: (path: string) =>
    getJSON<{ report: QualityReport; spectrogram: Spectrogram | null }>(
      `/api/quality?path=${encodeURIComponent(path)}`,
    ),
  scan: () => sendJSON<unknown>("POST", "/api/quality/scan"),
  stop: () => sendJSON<unknown>("POST", "/api/quality/scan/stop"),
  results: () =>
    getJSON<{
      running: boolean;
      done: number;
      total: number;
      reports: Record<string, QualityReport>;
    }>("/api/quality/results"),
};

// ---- Duplicates ----------------------------------------------------------------

export interface DuplicateGroup {
  artist: string;
  title: string;
  version: string;
  count: number;
  files: {
    path: string;
    file: string;
    format: string;
    size_mb: number | null;
    lossless: boolean;
    fake_lossless: boolean;
    artist: string;
    title: string;
    version: string;
    recommended_keep: boolean;
  }[];
}

export const libraryApi = {
  duplicates: () =>
    getJSON<{ configured: boolean; count: number; groups: DuplicateGroup[] }>(
      "/api/library/duplicates",
    ),
};

// ---- A track's details -------------------------------------------------------------

/** A saved set a track was played in. */
export interface TrackSet {
  id: string;
  title: string;
  platform: "youtube" | "soundcloud" | "apple" | "1001";
  image: string | null;
  /** Its number in the set, and when it plays (seconds), if known. */
  n: number;
  at: number | null;
  /** What was played just before and after it, and with it (a mashup). */
  before: Neighbour | null;
  after: Neighbour | null;
  with: Neighbour[];
}

/** A track played next to another in a set (owned: in the library). */
export interface Neighbour {
  artist: string;
  title: string;
  version: string;
  id: boolean;
  owned: boolean;
}

export const trackApi = {
  sets: (artist: string, title: string, version: string) =>
    getJSON<{ sets: TrackSet[] }>(
      `/api/track/sets?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&version=${encodeURIComponent(version)}`,
    ).then((r) => r.sets),
};

// ---- Import from another folder ------------------------------------------------------

/** A file in the folder being imported from. */
export interface ImportItem {
  path: string;
  file: string;
  folder: string;
  artist: string;
  title: string;
  version: string;
  format: string;
  size_mb: number | null;
  /** Its name in the library's convention, if renamed. */
  tidy_name: string;
  /** Library files that are the same cut. */
  in_library: {
    path: string;
    file: string;
    format: string;
    size_mb: number | null;
  }[];
}

async function importJSON<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...AUTH },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail ?? `failed (${res.status})`);
  return data as T;
}

export const importApi = {
  /** A file's details to review, from its tags or name. */
  suggestion: (path: string) =>
    getJSON<StagingDetails>(
      `/api/import/suggestion?path=${encodeURIComponent(path)}`,
    ),
  /** Copy one reviewed file into `folder`, tagging the copy (never the original). */
  approve: (path: string, form: StagingForm, folder: string) =>
    importJSON<{ to: string; name: string }>("/api/import/approve", {
      ...approveBody(path, form),
      folder,
    }),
  preview: (source: string) =>
    importJSON<{ source: string; items: ImportItem[]; folders: string[] }>(
      "/api/import/preview",
      { source },
    ),
  /** Copies (never moves) the picked files into `folder` in the library. */
  copy: (
    items: {
      path: string;
      rename: string | null;
      /** Accepted catalogue details: saved as the copy's metadata. */
      spotify?: CatalogueTrack | null;
      /** "original": the catalogue only has the original of this file's cut. */
      spotify_match?: "exact" | "original";
    }[],
    folder: string,
  ) =>
    importJSON<{ copied: { from: string; to: string }[] }>("/api/import/copy", {
      items,
      folder,
    }).then((r) => r.copied),
};
