// The extended cut of a track's version, for a Soulseek search when the
// library only has a shorter one.

const ORIGINAL =
  /^(original( mix| version)?|radio( edit| mix)?|edit|single( version)?)$/i;
const RADIO = /\s*[-–(]?\s*radio edit\)?\s*$/i;

export function isExtended(version: string): boolean {
  return /\bextended\b/i.test(version);
}

/** "" → "Extended Mix"; "Fisher Remix" → "Fisher Extended Remix". */
export function extendedVersion(version: string): string {
  const v = version.replace(RADIO, "").trim();
  if (!v || ORIGINAL.test(v)) return "Extended Mix";
  const m = v.match(/^(.*\S)\s+(remix|mix|edit|rework|version)$/i);
  return m ? `${m[1]} Extended ${m[2]}` : `${v} Extended`;
}
