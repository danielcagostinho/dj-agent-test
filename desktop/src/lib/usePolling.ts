import { useEffect, useRef } from "react";
import { poll } from "./poll";

/**
 * Calls `fn` every `ms` milliseconds while `active`. Return `false` from `fn`
 * to stop until `active` turns off and on again. Always calls the latest `fn`,
 * so it can read current state without restarting the timer.
 */
export function usePolling(
  fn: () => unknown,
  ms: number,
  { active = true, immediate = false }: { active?: boolean; immediate?: boolean } = {},
) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    return poll(() => latest.current(), ms, { immediate });
  }, [active, ms, immediate]);
}
