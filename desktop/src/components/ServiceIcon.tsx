import { AudioLines } from "lucide-react";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { cn } from "@/lib/utils";

/** Which service a track (or release, artist) came from, by its uri: the
 *  catalogue is Deezer's; wishes saved before the app dropped Spotify can
 *  still be Spotify tracks. */
export type Service = "deezer" | "spotify";
export const serviceOf = (uri?: string | null): Service =>
  uri?.startsWith("deezer:") ? "deezer" : "spotify";
export const SERVICE_NAME: Record<Service, string> = {
  deezer: "Deezer",
  spotify: "Spotify",
};

/** The service's mark, for "Open in …" buttons. */
export function ServiceIcon({
  uri,
  className,
}: {
  uri?: string | null;
  className?: string;
}) {
  return serviceOf(uri) === "deezer" ? (
    <AudioLines className={cn("h-4 w-4 text-[#a238ff]", className)} />
  ) : (
    <SpotifyIcon className={className} />
  );
}
