// A dialog over everything: a dimmed backdrop (a click on it closes, unless
// `dismissable` is false), Esc closes the top one (lib/useEscape), and it
// renders into <body> on the `dialog` layer, so nothing on the page or the
// floating player can end up above it. It rises in when it opens and sinks out
// when it closes.
import type { ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useEscape } from "@/lib/useEscape";
import { cn } from "@/lib/utils";

const OUT_MS = 150;

/** Callers drop a dialog by not rendering it, so it can't wait to animate
 *  out: when it goes, a still copy of its last frame fades out in its place. */
function useExitGhost(ref: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (!node || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        return;
      const ghost = node.cloneNode(true) as HTMLElement;
      ghost.setAttribute("aria-hidden", "true");
      ghost.style.pointerEvents = "none";
      const box = ghost.querySelector<HTMLElement>('[role="dialog"]');
      box?.removeAttribute("role");
      // Swap the way in for the way out: drop every animation class first
      // (they're "motion-safe:animate-…", and would otherwise replay).
      for (const el of [ghost, box]) {
        if (!el) continue;
        for (const c of [...el.classList])
          if (c.includes("animate-")) el.classList.remove(c);
      }
      ghost.classList.add("animate-fade-out");
      box?.classList.add("animate-dialog-out");
      document.body.appendChild(ghost);
      window.setTimeout(() => ghost.remove(), OUT_MS + 50);
    };
  }, [ref]);
}

export function Dialog({
  onClose,
  label,
  dismissable = true,
  className,
  children,
}: {
  onClose: () => void;
  /** For screen readers, when the dialog has no visible heading to name it. */
  label?: string;
  /** Close on a click outside (on by default). */
  dismissable?: boolean;
  /** The box's size and padding, e.g. "max-w-3xl p-6". */
  className?: string;
  children: ReactNode;
}) {
  useEscape(onClose);
  const backdrop = useRef<HTMLDivElement>(null);
  useExitGhost(backdrop);
  return createPortal(
    <div
      ref={backdrop}
      className="fixed inset-0 z-dialog flex items-center justify-center bg-black/60 p-6 motion-safe:animate-backdrop-in"
      onMouseDown={(e) =>
        dismissable && e.target === e.currentTarget && onClose()
      }
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={cn(
          "max-h-full w-full rounded-xl border border-border bg-background shadow-2xl motion-safe:animate-dialog-in",
          className,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
