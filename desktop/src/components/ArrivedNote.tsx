import { useEffect, useState, useSyncExternalStore } from "react";
import { type Folder, arrivals } from "@/lib/arrivals";
import { tagClass } from "@/components/ui/tag";

/** New-track state for one folder: `note` each load's paths; `count` is how
 *  many just arrived (for a few seconds); `isNew` marks rows until restart. */
export function useArrived(folder: Folder) {
  const version = useSyncExternalStore(
    arrivals.subscribe,
    () => arrivals.version,
  );
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!count) return;
    const t = window.setTimeout(() => setCount(0), 6000);
    return () => window.clearTimeout(t);
  }, [count]);

  return {
    count,
    version,
    note(paths: string[]) {
      const added = arrivals.note(folder, paths);
      if (added) setCount(added);
    },
    isNew: (path: string) => arrivals.isNew(folder, path),
  };
}

export function ArrivedNote({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">
      {count === 1 ? "1 new track" : `${count.toLocaleString()} new tracks`}
    </span>
  );
}

/** The tag on a row that arrived since the app opened. */
export function NewTag() {
  return (
    <span
      title="Arrived since you opened the app"
      className={tagClass(
        "emerald",
        "ml-2 font-semibold uppercase tracking-wide",
      )}
    >
      New
    </span>
  );
}
