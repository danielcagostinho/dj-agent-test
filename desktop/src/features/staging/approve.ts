// Approving a reviewed file: the checked details (and the accepted Deezer
// match) as the sidecar takes them. Staging moves the file in; Import copies it.
import type { StagingForm } from "@/features/staging/StagingEditor";
import { stagingApi } from "@/features/staging/api";

/** What an approve sends: the details, and the Deezer match if accepted. */
export function approveBody(path: string, f: StagingForm) {
  const m = f.meta?.match ?? null;
  return {
    path,
    artist: f.artist,
    title: f.title,
    version: f.version,
    genre: f.genre,
    album: m?.album ?? "",
    year: f.meta?.year ?? "",
    match: m,
    match_kind: f.meta?.kind ?? "exact",
  };
}

/** Tag, rename and move a Staging file into the library. */
export function approveStaged(path: string, f: StagingForm) {
  return stagingApi.approve(approveBody(path, f));
}
