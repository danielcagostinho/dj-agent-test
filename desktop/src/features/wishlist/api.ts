// The wishlist feature's calls to the sidecar (the shared helpers are in lib/http.ts).
import { SoulseekFind } from "@/features/soulseek/api";
import { SpotifyTrack, spotifyJSON } from "@/features/spotify/api";
import { getJSON, sendJSON } from "@/lib/http";

// ---- Wishlist ----------------------------------------------------------------------

export interface WishArrival {
  folder: "staging" | "library";
  path: string;
  name: string;
  found_at: number;
}

export interface WishItem {
  uri: string;
  id: string;
  artist: string;
  artists: string[];
  title: string;
  version: string;
  album: string | null;
  image: string | null;
  url: string | null;
  added_at: number;
  /** A file in staging or the library that matches, waiting for the user to
   *  check it's the right track (or, once `got_at` is set, the confirmed one). */
  arrival?: WishArrival;
  /** When the user confirmed the arrival: they have it now. */
  got_at?: number;
  /** Soulseek (feature flag): watched daily, and when it was first found. */
  soulseek?: SoulseekFind;
  /** "id": an unidentified track from a tracklist (no Spotify track; `uri` is
   *  the app's own key), kept with the tracklist's link to check back on.
   *  "manual": a track Spotify doesn't have, wished for as written.
   *  "remix": a remix Spotify only has the original of (its details, the
   *  remix's version; `original_uri` opens the original). */
  kind?: "id" | "manual" | "remix";
  original_uri?: string;
  /** An ID's place in the set, and its line as pasted. */
  position?: number;
  line?: string;
  /** The saved set its tracklist belongs to, and when it plays there (s). */
  from_set?: { id: string; title: string; at: number | null };
  /** The saved sets that play it (or it was added from), A-Z. */
  in_sets?: { id: string; title: string }[];
  /** Where it was added from, e.g. a Spotify playlist. */
  source: {
    playlist_id?: string;
    playlist_name?: string | null;
    search?: string;
    release_name?: string;
    /** The name given to a pasted tracklist, and its web page. */
    tracklist?: string;
    tracklist_url?: string;
  };
}

/** One track read from a pasted tracklist. `id`: an unidentified track. */
export interface TracklistLine {
  /** Its place in the set, from 1. */
  n: number;
  line: string;
  artist: string;
  title: string;
  version: string;
  id: boolean;
}

/** A tracklist line looked up on Spotify: the exact cut, else the original. */
export interface TracklistMatch {
  match: SpotifyTrack | null;
  kind: "exact" | "original" | null;
  owned: boolean;
  wished: boolean;
}

export interface WishLookup {
  running: boolean;
  /** Written wishes still without a cover (worth looking up). */
  waiting?: number;
  result: { looked_up: number; identified: number; covers: number } | null;
  error: string | null;
}

export const wishlistApi = {
  all: () =>
    getJSON<{ items: WishItem[] }>("/api/wishlist").then((r) => r.items),
  add: (
    track: Omit<SpotifyTrack, "owned"> & { owned?: boolean },
    source: WishItem["source"],
  ) =>
    spotifyJSON<{ item: WishItem; added: boolean }>("POST", "/api/wishlist", {
      track,
      source,
    }),
  remove: (uri: string) =>
    spotifyJSON<{ removed: string }>("POST", "/api/wishlist/remove", { uri }),
  /** Look written wishes (lines not found before) up on Deezer, in the
   *  background: the same cut becomes that track, else the original's cover. */
  lookup: () => spotifyJSON<WishLookup>("POST", "/api/wishlist/lookup"),
  lookupState: () => spotifyJSON<WishLookup>("GET", "/api/wishlist/lookup"),
  /** The tracks in a pasted tracklist, the first web link in it, and the
   *  set's name if the paste starts with one (as 1001Tracklists copies do). */
  parseTracklist: (text: string) =>
    sendJSON<{
      tracks: TracklistLine[];
      url: string | null;
      title: string | null;
    }>("POST", "/api/wishlist/tracklist/parse", { text }),
  /** Look a line up (on Deezer; on Spotify when the matches go into a
   *  Spotify playlist, which needs Spotify ids). */
  matchLine: (t: TracklistLine, service: "deezer" | "spotify" = "deezer") =>
    spotifyJSON<TracklistMatch>("POST", "/api/wishlist/tracklist/match", {
      artist: t.artist,
      title: t.title,
      version: t.version,
      service,
    }),
  /** Spotify tracks, plus IDs to keep (these need `source.tracklist_url`). */
  addMany: (
    tracks: SpotifyTrack[],
    source: WishItem["source"],
    ids: TracklistLine[] = [],
    /** Tracks Spotify doesn't have, kept as written. */
    unmatched: TracklistLine[] = [],
    /** Remixes Spotify only has the original of: the original + the remix. */
    remixes: { track: SpotifyTrack; version: string }[] = [],
  ) =>
    spotifyJSON<{ added: number }>("POST", "/api/wishlist/bulk", {
      tracks,
      ids,
      unmatched,
      remixes,
      source,
    }),
  /** The arrived file is the right track. */
  confirm: (uri: string) =>
    spotifyJSON<{ item: WishItem }>("POST", "/api/wishlist/confirm", { uri }),
  /** The arrived file isn't the right track; it won't be matched again. */
  reject: (uri: string) =>
    spotifyJSON<{ item: WishItem }>("POST", "/api/wishlist/reject", { uri }),
};

/** A wish whose track has turned up and hasn't been reviewed yet. */
export const awaitingReview = (i: WishItem) => !!i.arrival && !i.got_at;
