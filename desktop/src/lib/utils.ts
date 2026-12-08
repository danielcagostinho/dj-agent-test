import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** shadcn's `cn` — merge conditional class names, de-duping Tailwind conflicts. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** A track's display title, always including the version — "Title (Version)". */
export function withVersion(title: string, version?: string) {
  return version ? `${title} (${version})` : title;
}
