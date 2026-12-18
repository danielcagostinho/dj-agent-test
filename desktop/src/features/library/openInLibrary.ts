// Show a library track from anywhere (e.g. a set's track you own): App
// switches to Library; the Library picks it up, scrolls to it and opens its
// details.

export const OPEN_IN_LIBRARY = "dj-open-in-library";

let pending: string | null = null;

export function openInLibrary(path: string) {
  pending = path;
  window.dispatchEvent(new Event(OPEN_IN_LIBRARY));
}

/** The track waiting to be shown (taken once). */
export function takePendingTrack() {
  const p = pending;
  pending = null;
  return p;
}
