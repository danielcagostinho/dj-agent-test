import { useEffect, useState } from "react";

/** How many tracks appeared since the last load, shown for a few seconds after
 *  the folder changes on its own. */
export function useArrived() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!count) return;
    const t = window.setTimeout(() => setCount(0), 6000);
    return () => window.clearTimeout(t);
  }, [count]);

  function compare(before: string[] | null, after: string[]) {
    if (!before) return;
    const seen = new Set(before);
    const added = after.filter((p) => !seen.has(p)).length;
    if (added) setCount(added);
  }
  return { count, compare };
}

export function ArrivedNote({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-300">
      {count === 1 ? "1 new track" : `${count.toLocaleString()} new tracks`}
    </span>
  );
}
