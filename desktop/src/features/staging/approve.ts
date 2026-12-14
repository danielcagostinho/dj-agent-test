// Approve a staged file: tag it with the checked details (and its Deezer match),
// rename it and move it into the library. Shared by Staging and Downloads.
import type { StagingForm } from "@/features/staging/StagingEditor";
import { stagingApi } from "@/features/staging/api";

export function approveStaged(path: string, f: StagingForm) {
  const m = f.meta?.match ?? null;
  return stagingApi.approve({
    path,
    artist: f.artist,
    title: f.title,
    version: f.version,
    genre: f.genre,
    album: m?.album ?? "",
    year: f.meta?.year ?? "",
    match: m,
    match_kind: f.meta?.kind ?? "exact",
  });
}
