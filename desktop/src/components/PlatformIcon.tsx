import {
  si1001tracklists,
  siApplemusic,
  siSoundcloud,
  siYoutube,
} from "simple-icons";
import { cn } from "@/lib/utils";

const ICONS = {
  youtube: { label: "YouTube", icon: siYoutube },
  soundcloud: { label: "SoundCloud", icon: siSoundcloud },
  apple: { label: "Apple Music", icon: siApplemusic },
  "1001": { label: "1001Tracklists", icon: si1001tracklists },
} as const;

/** The YouTube, SoundCloud, Apple Music or 1001Tracklists logo, unmodified and in its brand colour (simple-icons
    is build-time only). */
export function PlatformIcon({
  platform,
  className,
}: {
  platform: keyof typeof ICONS;
  className?: string;
}) {
  const { label, icon } = ICONS[platform];
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 24 24"
      fill={`#${icon.hex}`}
      className={cn("h-4 w-4 shrink-0", className)}
    >
      <path d={icon.path} />
    </svg>
  );
}
