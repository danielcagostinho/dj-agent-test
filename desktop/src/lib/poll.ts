// Repeating a check on a timer (the plain-JS core of usePolling, so it can be
// tested without React).

/**
 * Calls `fn` every `ms` milliseconds until the returned stop() is called, or
 * until `fn` returns (or resolves to) `false`. A tick is skipped while the
 * previous call is still running, so slow requests never pile up. A call that
 * throws is ignored: the next tick tries again.
 */
export function poll(
  fn: () => unknown,
  ms: number,
  { immediate = false }: { immediate?: boolean } = {},
): () => void {
  let stopped = false;
  let busy = false;
  const timer = setInterval(() => void tick(), ms);

  function stop() {
    stopped = true;
    clearInterval(timer);
  }

  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      if ((await fn()) === false) stop();
    } catch {
      // The sidecar busy or restarting: try again next tick.
    } finally {
      busy = false;
    }
  }

  if (immediate) void tick();
  return stop;
}
