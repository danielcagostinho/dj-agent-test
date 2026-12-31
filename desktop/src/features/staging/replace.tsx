// Adding an extended cut when the library has the same track (the same remix,
// or the original) in a shorter cut: the user picks Replace (the shorter file
// goes to the Trash once the new one is in, so it can be put back) or Keep
// both. Nothing is trashed if the add is refused.
import { useEffect, useState } from "react";
import { enc, getJSON } from "@/lib/http";

export interface ShorterCut {
  path: string;
  name: string;
  version: string;
}

const isExtended = (v: string) => /\bextended\b/i.test(v);

type Identity = { artist: string; title: string; version: string };

function lookup({ artist, title, version }: Identity) {
  return getJSON<{ files: ShorterCut[] }>(
    `/api/library/shorter-cuts?artist=${enc(artist)}&title=${enc(title)}&version=${enc(version)}`,
    1,
  );
}

/** The library files this download would replace (none unless it's an
 *  extended cut). Follows the details as they're edited. */
export function useShorterCuts(f: Identity | null | undefined): ShorterCut[] {
  const [result, setResult] = useState<{ key: string; files: ShorterCut[] }>();
  const artist = f?.artist ?? "";
  const title = f?.title ?? "";
  const version = f?.version ?? "";
  const key = JSON.stringify([artist, title, version]);
  useEffect(() => {
    setResult(undefined);
    if (!artist.trim() || !title.trim() || !isExtended(version)) {
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      lookup({ artist, title, version }).then(
        (r) => live && setResult({ key, files: r.files }),
        () => live && setResult(undefined),
      );
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [artist, title, version, key]);
  return result?.key === key ? result.files : [];
}

/** Move the replaced files to the Trash; how many went. */
export async function trashShorterCuts(
  files: ShorterCut[],
  submitted: Identity,
): Promise<number> {
  // Recheck after approval. Never expand the list the user actually saw.
  const fresh = await lookup(submitted).catch(() => null);
  if (!fresh || !files.every((f) => fresh.files.some((r) => r.path === f.path)))
    return 0;
  let gone = 0;
  for (const f of files)
    if (await window.djAgent?.trashLibraryFile?.(f.path)) gone += 1;
  return gone;
}

/** What a replace did, for the note after adding. */
export function replacedNote(files: ShorterCut[], gone: number): string {
  if (gone === files.length)
    return gone === 1
      ? `Moved “${files[0].name}” to the Trash.`
      : `Moved ${gone} shorter cuts to the Trash.`;
  return `Couldn’t move ${files.length - gone} of the shorter cuts to the Trash: they’re still in your library.`;
}

/** "You have the shorter cut: …", above the Replace / Keep both buttons. */
export function ShorterCutsNote({ files }: { files: ShorterCut[] }) {
  if (!files.length) return null;
  return (
    <p className="text-xs text-sky-300">
      {files.length === 1
        ? "You have a shorter cut: "
        : "You have shorter cuts: "}
      {files.map((f) => f.name).join(", ")}. Replace it with this one (the
      shorter cut goes to the Trash), or keep both.
    </p>
  );
}
