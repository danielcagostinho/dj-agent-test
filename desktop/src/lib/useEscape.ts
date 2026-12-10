import { useEffect, useRef } from "react";

// Esc closes the dialog on top. Dialogs register on open; when several are
// open (e.g. quality over a track's details), only the last one closes.
const stack: { current: () => void }[] = [];

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !stack.length) return;
  e.preventDefault();
  stack[stack.length - 1].current();
});

export function useEscape(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    const entry = { current: () => ref.current() };
    stack.push(entry);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, []);
}
