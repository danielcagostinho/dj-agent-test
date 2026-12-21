// The set player's arrow keys: ← and → move 5 seconds, as YouTube's own
// player does, but from anywhere in the app (its keys only work while the
// video has focus, which clicking a track in the list takes away).

export const ARROW_STEP = 5;

type Key = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/** Where an arrow key moves the set to, or null if it isn't one of ours. */
export function arrowSeek(
  e: Key,
  time: number,
  duration: number,
): number | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  const step =
    e.key === "ArrowRight"
      ? ARROW_STEP
      : e.key === "ArrowLeft"
        ? -ARROW_STEP
        : 0;
  if (!step) return null;
  const at = Math.max(0, time + step);
  return duration > 0 ? Math.min(duration, at) : at;
}

/** Keys typed here belong to the element (text, sliders, menus, lists). */
export function keyBelongsTo(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.(
    'input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="slider"]',
  );
}
