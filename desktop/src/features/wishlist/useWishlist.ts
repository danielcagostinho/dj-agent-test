import { useCallback, useEffect, useMemo, useState } from "react";
import { type CatalogueTrack } from "@/features/catalogue/api";
import { type WishItem, wishlistApi } from "@/features/wishlist/api";

// Same cut = same first artist, title and version (mirrors dj_agent/wishlist.py),
// so a track the catalogue lists under another ID still shows as already wished.
const norm = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const version = (v: string | null | undefined) =>
  ["original", "original mix", "original version"].includes(norm(v))
    ? ""
    : norm(v);
const identity = (t: {
  artists?: string[];
  artist?: string;
  title: string;
  version?: string;
}) =>
  `${norm(t.artists?.[0] ?? t.artist)}|${norm(t.title)}|${version(t.version)}`;

/** The wishlist, with add/remove that update it in place. */
export function useWishlist() {
  const [items, setItems] = useState<WishItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setItems(await wishlistApi.all());
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const byIdentity = useMemo(() => {
    const m = new Map<string, WishItem>();
    for (const i of items ?? []) if (i.kind !== "id") m.set(identity(i), i);
    return m;
  }, [items]);

  /** The wish for this catalogue track (same ID or same cut), if any. */
  const wishFor = (t: CatalogueTrack) =>
    items?.find((i) => i.uri === t.uri) ?? byIdentity.get(identity(t)) ?? null;

  async function add(t: CatalogueTrack, source: WishItem["source"]) {
    setError(null);
    try {
      const { item } = await wishlistApi.add(t, source);
      setItems((cur) =>
        cur?.some((i) => i.uri === item.uri) ? cur : [item, ...(cur ?? [])],
      );
    } catch (e) {
      setError(String(e));
    }
  }

  async function remove(uri: string) {
    setError(null);
    try {
      await wishlistApi.remove(uri);
      setItems((cur) => cur?.filter((i) => i.uri !== uri) ?? null);
    } catch (e) {
      setError(String(e));
    }
  }

  return { items, error, wishFor, add, remove, reload };
}
