// The Soulseek and 1001Tracklists pages are native views the main process
// draws over the window: always above the page's HTML, whatever its z-index.
// So anything that should show above them (the Downloads panel) marks itself
// `data-covers-native`, and the views' rectangles stop where it starts.

export const COVERS_NATIVE = "data-covers-native";

/** `el`'s rectangle, cut short on the right where a panel marked
 *  `data-covers-native` comes in over it (it follows the panel as it slides). */
export function nativeViewRect(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  let right = r.right;
  for (const cover of document.querySelectorAll<HTMLElement>(`[${COVERS_NATIVE}]`)) {
    const c = cover.getBoundingClientRect();
    const overlaps = c.left < right && c.right > r.left && c.top < r.bottom && c.bottom > r.top;
    if (overlaps) right = Math.max(r.left, Math.min(right, c.left));
  }
  return { x: r.x, y: r.y, width: Math.max(0, right - r.left), height: r.height };
}
