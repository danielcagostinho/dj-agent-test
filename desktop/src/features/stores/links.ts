// Where to buy a track: links built from its artist, title and version.

const ORIGINAL = /^(original|original mix|original version)$/i;

export interface StoreTrack {
  artist: string;
  title: string;
  version?: string | null;
}

/** "Artist Title Version", without an original-mix version (stores leave it off). */
export function storeQuery({ artist, title, version }: StoreTrack): string {
  const v = (version ?? "").trim();
  return [artist, title, ORIGINAL.test(v) ? "" : v]
    .map((p) => p.trim())
    .filter(Boolean)
    .join(" ");
}

export function beatportUrl(t: StoreTrack): string {
  return `https://www.beatport.com/search/tracks?${new URLSearchParams({ q: storeQuery(t) })}`;
}

/** Apple's search, for when its store doesn't find the track itself. */
export function appleSearchUrl(t: StoreTrack, country: string): string {
  return `https://music.apple.com/${country.toLowerCase()}/search?${new URLSearchParams({ term: storeQuery(t) })}`;
}

/** The store country from a locale ("en-CA" → "CA"); "US" when it has none. */
export function storeCountry(locale: string | undefined): string {
  const m = /[-_]([A-Za-z]{2})\b/.exec(locale ?? "");
  return m ? m[1].toUpperCase() : "US";
}
