// Searching the catalogue: the full search and the as-you-type preview.
import { useEffect, useRef, useState } from "react";
import {
  type CatalogueArtist,
  type CatalogueTrack,
  catalogue,
} from "@/features/catalogue/api";
import { catalogueMessage as message } from "@/features/catalogue/api";

// The last search survives switching sections and views.
let lastSearch: { q: string; results: CatalogueTrack[]; more: boolean } | null =
  null;

/** Track search (Deezer): query, paged results (10 per call, up to 100). */
export function useTrackSearch() {
  const [q, setQ] = useState(lastSearch?.q ?? "");
  const [results, setResults] = useState<CatalogueTrack[] | null>(
    lastSearch?.results ?? null,
  );
  const [more, setMore] = useState(lastSearch?.more ?? false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const searched = useRef(lastSearch?.q ?? "");

  async function run(offset = 0, override?: string) {
    const query = override ?? (offset ? searched.current : q.trim());
    if (!query) return;
    setBusy(true);
    setErr(null);
    try {
      const page = await catalogue.search(query, offset);
      const next = offset ? [...(results ?? []), ...page] : page;
      const hasMore = page.length === 10 && next.length < 100;
      searched.current = query;
      setResults(next);
      setMore(hasMore);
      lastSearch = { q: query, results: next, more: hasMore };
    } catch (e) {
      setErr(message(e));
    } finally {
      setBusy(false);
    }
  }

  return { q, setQ, results, more, busy, err, run, searched: searched.current };
}

const PREVIEW_DEBOUNCE_MS = 250;
const previewCache = new Map<
  string,
  { artists: CatalogueArtist[]; tracks: CatalogueTrack[] }
>();

/** Top artists + tracks for what's typed, fetched after a short pause. Cached
    per query; answers to older keystrokes are dropped. */
export function usePreview(q: string, enabled: boolean) {
  const [preview, setPreview] = useState<{
    artists: CatalogueArtist[];
    tracks: CatalogueTrack[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const latest = useRef("");

  useEffect(() => {
    const query = q.trim();
    latest.current = query;
    if (!enabled || query.length < 2) {
      setPreview(null);
      setLoading(false);
      return;
    }
    const cached = previewCache.get(query.toLowerCase());
    if (cached) {
      setPreview(cached);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const p = await catalogue.preview(query);
        previewCache.set(query.toLowerCase(), p);
        if (latest.current === query) setPreview(p);
      } catch {
        /* the full search will report errors */
      } finally {
        if (latest.current === query) setLoading(false);
      }
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [q, enabled]);

  return { preview, loading };
}
