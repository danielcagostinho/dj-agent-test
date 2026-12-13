// Scrollbars show only while their box is scrolling (like macOS overlay
// scrollbars), so content doesn't sit against a bar all the time. The scroll
// event doesn't bubble, so one capturing listener sees every box.
export function showScrollbarsWhileScrolling(): void {
  const timers = new WeakMap<Element, number>();
  document.addEventListener(
    "scroll",
    (e) => {
      const el =
        e.target === document ? document.documentElement : e.target;
      if (!(el instanceof Element)) return;
      el.classList.add("is-scrolling");
      window.clearTimeout(timers.get(el));
      timers.set(
        el,
        window.setTimeout(() => el.classList.remove("is-scrolling"), 900),
      );
    },
    { capture: true, passive: true },
  );
}
