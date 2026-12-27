// Track lookups (Deezer, through the sidecar's /api/catalogue routes): search,
// artists, releases and remixes. The shared helpers are in lib/http.ts.
import { API_BASE, AUTH, enc } from "@/lib/http";

export interface ArtistRef {
  id: string;
  name: string;
}

export interface CatalogueRelease {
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

export interface CatalogueTrack {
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

export interface CatalogueArtist {
  id: string;
  uri: string;
  name: string;
  image: string | null;
  url: string | null;
}

/** A catalogue call that failed; `code` is e.g. "rate_limited". */
export class CatalogueApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string | null,
  ) {
    super(message);
  }
}

/** Friendly wording for the catalogue's "too many requests" answers, or null. */
export function catalogueLimitText(e: unknown): string | null {
  if (!(e instanceof CatalogueApiError)) return null;
  if (e.code === "quota_exceeded" || e.code === "rate_limited")
    return "The music catalogue is busy. Try again in a moment.";
  return null;
}

export async function catalogueJSON<T>(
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
    let detail = `Request failed (${res.status})`;
    let code: string | null = null;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : detail;
      code = j.code ?? null;
    } catch {
      /* no JSON body */
    }
    throw new CatalogueApiError(detail, res.status, code);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const catalogue = {
  /** An artist and their releases in `groups` (default: albums and singles). */
  artist: (id: string, groups = "album,single") =>
    catalogueJSON<{
      artist: CatalogueArtist;
      /** The first page only: `more` says there are others (artistReleases). */
      releases: CatalogueRelease[];
      total_releases: number;
      more: boolean;
      /** Release lists were limited just now; the rest of the page is fine. */
      releases_unavailable?: boolean;
    }>("GET", `/api/catalogue/artists/${enc(id)}?groups=${enc(groups)}`),
  /** The artist's popular songs. */
  artistTracks: (id: string, name: string) =>
    catalogueJSON<{ tracks: CatalogueTrack[] }>(
      "GET",
      `/api/catalogue/artists/${enc(id)}/tracks?name=${enc(name)}`,
    ).then((r) => r.tracks),
  artistReleases: (id: string, groups: string) =>
    catalogueJSON<{ releases: CatalogueRelease[] }>(
      "GET",
      `/api/catalogue/artists/${enc(id)}/releases?groups=${enc(groups)}`,
    ).then((r) => r.releases),
  album: (id: string) =>
    catalogueJSON<{ album: CatalogueRelease; tracks: CatalogueTrack[] }>(
      "GET",
      `/api/catalogue/albums/${enc(id)}`,
    ),
  /** Top artists and tracks for a partial query: the as-you-type preview. */
  preview: (q: string) =>
    catalogueJSON<{ artists: CatalogueArtist[]; tracks: CatalogueTrack[] }>(
      "GET",
      `/api/catalogue/search/preview?q=${enc(q)}`,
    ),
  /** Up to 10 tracks per call; `offset` pages through more. */
  search: (q: string, offset = 0) =>
    catalogueJSON<{ tracks: CatalogueTrack[] }>(
      "GET",
      `/api/catalogue/search?q=${enc(q)}${offset ? `&offset=${offset}` : ""}`,
    ).then((r) => r.tracks),
  /** Other versions of a track (remixes, edits, dubs), without the original
   *  cut and the version given. */
  remixes: (artist: string, title: string, version: string) =>
    catalogueJSON<{ tracks: CatalogueTrack[] }>(
      "GET",
      `/api/catalogue/remixes?artist=${enc(artist)}&title=${enc(title)}&version=${enc(version)}`,
    ).then((r) => r.tracks),
};

/** Open a track, release or artist page: Deezer's site (or, for an older
 *  Spotify wish, the Spotify app if installed, else its web player). */
export function openTrackLink(
  uri: string | null | undefined,
  url: string | null | undefined,
) {
  if (window.djAgent?.openLink)
    void window.djAgent.openLink(uri ?? null, url ?? null);
  else if (url) window.open(url, "_blank");
}

/** A failed catalogue call, in words for the window. */
export function catalogueMessage(e: unknown): string {
  if (e instanceof CatalogueApiError) return catalogueLimitText(e) ?? e.message;
  return e instanceof Error ? e.message : String(e);
}
