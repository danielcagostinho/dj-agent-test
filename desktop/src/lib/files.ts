/** A file's name from its path (either slash). */
export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** A file's extension, lower case, without the dot ("" if none). */
export function extOf(path: string): string {
  const name = baseName(path);
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

/** The library's file name for a track: "Artist - Title (Version).ext". */
export function trackFileName(
  t: { artist: string; title: string; version: string },
  ext: string,
): string {
  const v = t.version.trim() ? ` (${t.version.trim()})` : "";
  return `${t.artist.trim()} - ${t.title.trim()}${v}.${ext}`;
}
