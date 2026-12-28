// An acapella's original, to look for on Soulseek when nobody has the
// acapella (as dj_agent/soulseek.py's without_acapella, for Download set).

// "Acapella", "Acappella", "A Cappella", "Accapella", "Vocals Only" (and a
// "Version" after it), with the brackets or dash it sits in.
const ACAPELLA =
  /\s*(?:[-–]\s*)?[([]?\s*\b(?:a\s?c+ap+el+a|vocals?\s+only)\b(?:\s+version)?\s*[)\]]?/gi;

const trim = (s: string) => s.replace(/^[\s\-–]+|[\s\-–]+$/g, "");

/** The track without its acapella ("Glue (Acapella)" → "Glue", "X Remix
 *  Acapella" → "X Remix"), or null if it isn't one. Without the wish's uri:
 *  the original isn't the wish, so downloading it confirms nothing. */
export function withoutAcapella<
  T extends { title: string; version?: string | null; uri?: string | null },
>(want: T): (Omit<T, "uri"> & { uri: undefined }) | null {
  const title = want.title ?? "";
  const version = want.version ?? "";
  const is = (s: string) => new RegExp(ACAPELLA.source, "i").test(s);
  if (!is(title) && !is(version)) return null;
  const t = trim(title.replace(ACAPELLA, ""));
  if (!t) return null;
  return {
    ...want,
    title: t,
    version: trim(version.replace(ACAPELLA, "")),
    uri: undefined,
  };
}
