import { siSpotify } from "simple-icons";
import { cn } from "@/lib/utils";

/** The Spotify icon, unmodified and in Spotify Green, as Spotify's design
    guidelines require wherever Spotify content is shown. (simple-icons is a
    build-time dependency: only this path ends up in the app.) */
export function SpotifyIcon({ className }: { className?: string }) {
  return (
    <svg
      role="img"
      aria-label="Spotify"
      viewBox="0 0 24 24"
      fill={`#${siSpotify.hex}`}
      className={cn("h-4 w-4 shrink-0", className)}
    >
      <path d={siSpotify.path} />
    </svg>
  );
}
