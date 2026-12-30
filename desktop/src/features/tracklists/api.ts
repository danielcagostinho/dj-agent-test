// The tracklists feature's calls to the sidecar (the shared helpers are in lib/http.ts).
/** The in-app 1001Tracklists page, for its panel's toolbar. */
export interface TracklistsState {
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Signed in to 1001Tracklists (null until a page has said). */
  signedIn: boolean | null;
}

/** Opening the 1001Tracklists panel (App listens for this). */
export const OPEN_1001 = "dj-open-1001";

/** Open 1001Tracklists in the app's panel (signed in once, kept): search
 *  results for `query`, a page of the site (`url`), or where it was left.
 *  Outside the app, a web search within the site / the page in a new tab. */
/** Where the panel was opened from, so it can import a tracklist there. */
export type TracklistsTarget =
  | { kind: "wishlist" }
  | { kind: "set"; setId: string; title: string }
  /** The Tracklists page: save the tracklist as a set of its own. */
  | { kind: "save" };

export function open1001(
  opts: {
    query?: string;
    url?: string;
    signin?: boolean;
    target?: TracklistsTarget;
  } = {},
) {
  if (window.djAgent?.open1001) {
    const { target, ...where } = opts;
    void window.djAgent.open1001(where);
    window.dispatchEvent(
      new CustomEvent(OPEN_1001, { detail: target ?? null }),
    );
  } else if (opts.url) window.open(opts.url, "_blank");
  else
    window.open(
      `https://www.google.com/search?q=${encodeURIComponent(`site:1001tracklists.com ${opts.query ?? ""}`)}`,
      "_blank",
    );
}

/** A 1001Tracklists page (opened in the app's own window). */
export const isTracklistsUrl = (url: string | null | undefined) =>
  !!url && /^https:\/\/([\w-]+\.)*(1001tracklists\.com|1001\.tl)\//i.test(url);

/** The clipboard's text (after copying a tracklist), or null if unavailable. */
export async function readClipboard(): Promise<string | null> {
  try {
    if (window.djAgent?.readClipboard)
      return await window.djAgent.readClipboard();
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}
