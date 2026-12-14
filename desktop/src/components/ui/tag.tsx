// A small status tag beside a name ("In library", "On wishlist", "In Staging",
// quality…): one size and shape everywhere, in a handful of tones.
import { cn } from "@/lib/utils";

export type TagTone = "sky" | "emerald" | "amber" | "red" | "muted";

export const TAG_TONES: Record<TagTone, string> = {
  sky: "bg-sky-500/15 text-sky-300",
  emerald: "bg-emerald-500/15 text-emerald-300",
  amber: "bg-amber-500/15 text-amber-300",
  red: "bg-red-500/15 text-red-300",
  muted: "bg-muted text-muted-foreground",
};

/** The classes for a tag: use on a <span>, or a <button> that is one. Extra
 *  classes win over the defaults (e.g. "ml-2", "uppercase"). */
export function tagClass(tone: TagTone, className?: string) {
  return cn(
    "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 align-middle text-[10px] font-medium leading-tight",
    TAG_TONES[tone],
    className,
  );
}
