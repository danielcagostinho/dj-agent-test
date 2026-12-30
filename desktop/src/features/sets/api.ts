// The sets feature's calls to the sidecar (the shared helpers are in lib/http.ts).
import { TracklistLine } from "@/features/wishlist/api";
import { API_BASE, AUTH, getJSON, sendJSON } from "@/lib/http";

/** A set's track: in the library, or on the wishlist (which wish, and
 *  whether it's watched on Soulseek). */
export interface TrackStatus {
  owned: boolean;
  /** The library file it is, when owned (to show it in the Library). */
  path?: string | null;
  /** Downloaded, waiting in Staging to be added to the library. */
  staged?: boolean;
  wished: boolean;
  wish?: string | null;
  watched?: boolean;
}

/** A saved YouTube / SoundCloud set or Apple Music album (see dj_agent/sets.py). */
/** Where a set's tracklist came from: 1001Tracklists, the page's chapters,
 *  description or top comment, or the user's own (typed, pasted or edited). */
export type TracklistSource =
  "1001" | "chapters" | "description" | "comment" | "custom" | SharedSource;

/** Other testers' versions of the set's tracklist, newest first. */
export type SharedSource =
  "shared" | "shared-2" | "shared-3" | "shared-4" | "shared-5";

/** The catalogue track a tracklist row was linked to (by this tester, or by
 *  whoever shared the version shown). */
export interface RowLink {
  uri: string;
  artist: string;
  title: string;
  version: string;
  name: string;
  album: string;
  url: string | null;
  image: string | null;
}

export interface SavedSet {
  id: string;
  platform: "youtube" | "soundcloud" | "apple" | "1001";
  key: string;
  url: string;
  title: string;
  author: string | null;
  image: string | null;
  /** The site's own embeddable player, or null if it can't be embedded. */
  embed: string | null;
  added_at: number;
  tracklist:
    | (TracklistLine & {
        at: number | null;
        /** A time out of order with the rest (a typo in the tracklist): shown,
         *  but not seeked to (`at` is null). */
        listed_at?: number;
        /** Which row it is, for linking it (saved sets). */
        key?: string;
        /** Linked to this catalogue track: artist/title/version are its. */
        link?: RowLink;
        /** The link was matched automatically (not by a tester). */
        link_auto?: boolean;
      })[]
    | null;
  tracklist_text: string | null;
  tracklist_url: string | null;
  /** Which of its tracklists is shown. */
  tracklist_source?: TracklistSource | null;
  /** Every tracklist found for it, by where it came from. */
  tracklist_sources?: Partial<Record<TracklistSource, string>>;
  /** Its page has been looked at for chapters/description/comment tracklists. */
  sources_checked?: boolean;
  favorite?: boolean;
  /** Where the user got to (seconds), to resume from. */
  position?: number;
  /** When it was last played (epoch seconds) and its length, if known. */
  played_at?: number;
  duration?: number;
  /** Ids of the user's crates it's in. */
  crates?: string[];
}

/** A collection of sets the user made ("Peak time", "Warm-up"). */
export interface Crate {
  id: string;
  name: string;
}

/** A YouTube video found by searching (to save as a set). */
export interface YouTubeResult {
  id: string;
  title: string;
  channel: string | null;
  image: string | null;
  published: string | null;
  url: string;
}

/** "For you": the user's artists and sets of theirs not yet saved. */
export interface ForYou {
  artists: { name: string; pinned: boolean; score?: number }[];
  rows: { artist: string; sets: YouTubeResult[] }[];
  /** Artists still to be looked up (YouTube search is limited per day). */
  waiting: number;
  preferences: { pinned: string[]; hidden: string[] };
}

export const setsApi = {
  /** How many wishes came from this set's tracklist (still being looked for). */
  wishCount: (id: string) =>
    getJSON<{ count: number }>(
      `/api/sets/${encodeURIComponent(id)}/wishes`,
    ).then((r) => r.count),
  /** Take them all off the wishlist. */
  clearWishes: async (id: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/${encodeURIComponent(id)}/wishes`,
      {
        method: "DELETE",
        headers: AUTH,
      },
    );
    if (!res.ok) throw new Error(`failed (${res.status})`);
    return ((await res.json()) as { removed: number }).removed;
  },
  forYou: () => getJSON<ForYou>("/api/sets/for-you"),
  /** Per track: already in the library / on the wishlist. */
  status: (id: string) =>
    getJSON<{ tracks: TrackStatus[] }>(
      `/api/sets/${encodeURIComponent(id)}/status`,
    ).then((r) => r.tracks),
  tracklistStatus: (tracks: TracklistLine[]) =>
    sendJSON<{ tracks: TrackStatus[] }>("POST", "/api/sets/tracklist-status", {
      tracks,
    }).then((r) => r.tracks),
  artist: (name: string, action: "pin" | "unpin" | "hide" | "unhide") =>
    sendJSON<{ pinned: string[]; hidden: string[] }>(
      "POST",
      "/api/sets/for-you/artist",
      { name, action },
    ),
  dismiss: (id: string) =>
    sendJSON<void>("POST", "/api/sets/for-you/dismiss", { id }),
  /** A set's details and player without saving it (to listen first). */
  preview: async (url: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/preview?url=${encodeURIComponent(url)}`,
      { headers: AUTH },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(body.detail ?? `couldn't open (${res.status})`);
    return body as { set: SavedSet; saved: string | null };
  },
  /** YouTube videos for a search; throws with the reason (busy, offline…). */
  search: async (q: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/search?q=${encodeURIComponent(q)}`,
      { headers: AUTH },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(
        res.status === 429
          ? "YouTube search is busy right now (it has a small daily allowance). Try again later, or paste a link."
          : (body.detail ?? `search failed (${res.status})`),
      );
    return (body as { items: YouTubeResult[] }).items;
  },
  all: () => getJSON<{ sets: SavedSet[] }>("/api/sets").then((r) => r.sets),
  /** The sets and the user's crates. */
  withCrates: () => getJSON<{ sets: SavedSet[]; crates: Crate[] }>("/api/sets"),
  addCrate: (name: string) =>
    sendJSON<{ crate: Crate }>("POST", "/api/sets/crates", { name }).then(
      (r) => r.crate,
    ),
  renameCrate: (id: string, name: string) =>
    sendJSON<{ crate: Crate }>(
      "PUT",
      `/api/sets/crates/${encodeURIComponent(id)}`,
      { name },
    ).then((r) => r.crate),
  removeCrate: (id: string) =>
    sendJSON<void>("DELETE", `/api/sets/crates/${encodeURIComponent(id)}`),
  setCrates: (id: string, crates: string[]) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/crates`,
      { crates },
    ).then((r) => r.set),
  /** Save a set; throws with the server's reason (not a set link, private…). */
  add: async (url: string) => {
    const res = await fetch(`${API_BASE}/api/sets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...AUTH },
      body: JSON.stringify({ url }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(body.detail ?? `couldn't save (${res.status})`);
    return body as { set: SavedSet; added: boolean };
  },
  /** Save the user's own tracklist (or a 1001Tracklists import) and show it. */
  /** Save a tracklist copied from 1001Tracklists as a set with no player
   *  (importing it again updates it). */
  from1001: (text: string, url: string) =>
    sendJSON<{ set: SavedSet; added: boolean }>("POST", "/api/sets/from-1001", {
      text,
      url,
    }),
  setTracklist: (
    id: string,
    text: string,
    url: string | null,
    source: "custom" | "1001" = "custom",
  ) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/tracklist`,
      { text, url, source },
    ).then((r) => r.set),
  /** Link a row to the exact catalogue track (null undoes it). Shared with
   *  other testers along with the tracklist. */
  linkRow: (id: string, key: string, track: object | null) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/links`,
      { key, track },
    ).then((r) => r.set),
  /** Match the tracklist's rows to catalogue tracks (the cache every tester
   *  shares first, then Deezer; exact cuts only). */
  autoLink: (id: string) =>
    sendJSON<{ set: SavedSet }>(
      "POST",
      `/api/sets/${encodeURIComponent(id)}/auto-link`,
    ).then((r) => r.set),
  /** Other testers' versions of the tracklist, offered as sources. */
  shared: (id: string) =>
    sendJSON<{ set: SavedSet; shared_error?: string }>(
      "POST",
      `/api/sets/${encodeURIComponent(id)}/shared`,
    ),
  /** Show the tracklist from another source the set has. */
  selectSource: (id: string, source: TracklistSource) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/tracklist/source`,
      { source },
    ).then((r) => r.set),
  remove: (id: string) =>
    sendJSON<void>("DELETE", `/api/sets/${encodeURIComponent(id)}`),
  savePosition: (id: string, at: number, duration?: number) =>
    sendJSON<void>("PUT", `/api/sets/${encodeURIComponent(id)}/position`, {
      at,
      duration: duration || null,
    }),
  favorite: (id: string, favorite: boolean) =>
    sendJSON<{ set: SavedSet }>(
      "PUT",
      `/api/sets/${encodeURIComponent(id)}/favorite`,
      { favorite },
    ).then((r) => r.set),
  /** Look on the set's page again for its tracklists; throws with the reason. */
  refreshSources: async (id: string) => {
    const res = await fetch(
      `${API_BASE}/api/sets/${encodeURIComponent(id)}/sources`,
      { method: "POST", headers: AUTH },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new Error(
        body.detail ?? `couldn't look on the page (${res.status})`,
      );
    return (body as { set: SavedSet }).set;
  },
};
