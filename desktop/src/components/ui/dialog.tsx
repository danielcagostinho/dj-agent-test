// A dialog over everything: a dimmed backdrop (a click on it closes, unless
// `dismissable` is false), Esc closes the top one (lib/useEscape), and it
// renders into <body> on the `dialog` layer, so nothing on the page or the
// floating player can end up above it.
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscape } from "@/lib/useEscape";
import { cn } from "@/lib/utils";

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
  return createPortal(
    <div
      className="fixed inset-0 z-dialog flex items-center justify-center bg-black/60 p-6 motion-safe:animate-appear"
      onMouseDown={(e) =>
        dismissable && e.target === e.currentTarget && onClose()
      }
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={cn(
          "max-h-full w-full rounded-xl border border-border bg-background shadow-2xl",
          className,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
