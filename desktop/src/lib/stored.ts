// Small settings kept in localStorage (the plain-JS core of useStoredState).

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The value saved under `key`, if it's one of `allowed` (any, if not given). */
export function readStored<T extends string>(
  store: KeyValueStore,
  key: string,
  fallback: T,
  allowed?: readonly T[],
): T {
  try {
    const v = store.getItem(key);
    if (v === null) return fallback;
    return !allowed || allowed.includes(v as T) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(store: KeyValueStore, key: string, value: string) {
  try {
    store.setItem(key, value);
  } catch {
    // Storage full or blocked: the choice just isn't remembered.
  }
}
