import { type RefObject, useEffect, useRef } from "react";

/** Calls `onOutside` on a mouse press outside `ref`'s element, while `active`. */
export function useClickOutside(
  ref: RefObject<HTMLElement>,
  onOutside: () => void,
  active = true,
) {
  const latest = useRef(onOutside);
  latest.current = onOutside;
  useEffect(() => {
    if (!active) return;
    const press = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) latest.current();
    };
    document.addEventListener("mousedown", press);
    return () => document.removeEventListener("mousedown", press);
  }, [ref, active]);
}
