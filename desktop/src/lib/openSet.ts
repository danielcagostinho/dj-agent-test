// Open a saved set from anywhere (e.g. a track's "Seen in sets"), optionally
// playing from a moment. App switches to Sets; the Sets page picks it up.

export const OPEN_SET = "dj-open-set";

let pending: { id: string; at: number | null } | null = null;

export function openSet(id: string, at: number | null = null) {
  pending = { id, at };
  window.dispatchEvent(new Event(OPEN_SET));
}

/** The set waiting to be opened (taken once). */
export function takePendingSet() {
  const p = pending;
  pending = null;
  return p;
}
