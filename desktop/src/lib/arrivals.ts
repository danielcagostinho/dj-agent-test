// Which tracks arrived in the library or staging folder while the app is open.
//
// The first load of each folder after launch is the baseline; anything that
// appears in a later load is "new" until it leaves the folder or the app
// restarts (nothing is saved). Lives outside the views so switching tabs keeps
// it. The Library view also stops marking a track once a metadata scan has
// looked at it.

export type Folder = "library" | "staging";

export class Arrivals {
  private known = new Map<Folder, Set<string>>();
  private fresh = new Map<Folder, Set<string>>();
  private listeners = new Set<() => void>();
  version = 0;

  /** Record a fresh load of `folder`; returns how many tracks just arrived. */
  note(folder: Folder, paths: string[]): number {
    let before = this.known.get(folder);
    const now = new Set(paths);
    // Nothing in common with last time: a different folder was chosen, so this
    // is a fresh start, not a folder full of new tracks.
    if (before?.size && now.size && !paths.some((p) => before!.has(p))) {
      before = undefined;
      this.fresh.set(folder, new Set());
    }
    this.known.set(folder, now);
    const fresh = this.fresh.get(folder) ?? new Set<string>();
    this.fresh.set(folder, fresh);

    let changed = false;
    for (const p of fresh) {
      if (!now.has(p)) {
        fresh.delete(p);
        changed = true;
      }
    }
    let added = 0;
    if (before) {
      for (const p of paths) {
        if (!before.has(p) && !fresh.has(p)) {
          fresh.add(p);
          added++;
        }
      }
    }
    if (added || changed) {
      this.version++;
      for (const l of this.listeners) l();
    }
    return added;
  }

  isNew(folder: Folder, path: string): boolean {
    return this.fresh.get(folder)?.has(path) ?? false;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** The app's one record, kept for as long as the window is open. */
export const arrivals = new Arrivals();
