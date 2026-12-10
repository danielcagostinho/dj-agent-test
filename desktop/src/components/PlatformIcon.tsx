import { siSoundcloud, siYoutube } from "simple-icons";
import { cn } from "@/lib/utils";

const ICONS = {
  youtube: { label: "YouTube", icon: siYoutube },
  soundcloud: { label: "SoundCloud", icon: siSoundcloud },
} as const;

/** The YouTube or SoundCloud logo, unmodified and in its brand colour (as
    with the Spotify icon; simple-icons is build-time only). */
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
