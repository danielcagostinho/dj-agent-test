// The spotify feature's calls to the sidecar (the shared helpers are in lib/http.ts).
import { API_BASE, AUTH, enc, getJSON } from "@/lib/http";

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
    return "The music catalogue is busy. Try again in a moment.";
  return null;
}

export async function spotifyJSON<T>(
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
    }>("GET", `/api/catalogue/artists/${enc(id)}?groups=${enc(groups)}`),
  /** The artist's popular songs (ranked by Spotify search; real top tracks are blocked). */
  artistTracks: (id: string, name: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/catalogue/artists/${enc(id)}/tracks?name=${enc(name)}`,
    ).then((r) => r.tracks),
  artistReleases: (id: string, groups: string) =>
    spotifyJSON<{ releases: SpotifyRelease[] }>(
      "GET",
      `/api/catalogue/artists/${enc(id)}/releases?groups=${enc(groups)}`,
    ).then((r) => r.releases),
  album: (id: string) =>
    spotifyJSON<{ album: SpotifyRelease; tracks: SpotifyTrack[] }>(
      "GET",
      `/api/catalogue/albums/${enc(id)}`,
    ),
  /** Top artists and tracks for a partial query: the as-you-type preview. */
  preview: (q: string) =>
    spotifyJSON<{ artists: SpotifyArtist[]; tracks: SpotifyTrack[] }>(
      "GET",
      `/api/catalogue/search/preview?q=${enc(q)}`,
    ),
  /** Up to 10 tracks per call (Spotify's limit); `offset` pages through more. */
  search: (q: string, offset = 0) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/catalogue/search?q=${enc(q)}${offset ? `&offset=${offset}` : ""}`,
    ).then((r) => r.tracks),
  /** Other versions of a track (remixes, edits, dubs), without the original
   *  cut and the version given. */
  remixes: (artist: string, title: string, version: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/catalogue/remixes?artist=${enc(artist)}&title=${enc(title)}&version=${enc(version)}`,
    ).then((r) => r.tracks),
  /** Search Spotify itself: for tracks going into a Spotify playlist. */
  searchSpotify: (q: string) =>
    spotifyJSON<{ tracks: SpotifyTrack[] }>(
      "GET",
      `/api/catalogue/search?q=${enc(q)}&service=spotify`,
    ).then((r) => r.tracks),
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
