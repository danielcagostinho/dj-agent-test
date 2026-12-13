// A "⋯" button that opens a short list of actions, to keep a toolbar to the
// one or two things people do most.
import { MoreHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  title?: string;
  disabled?: boolean;
  danger?: boolean;
}

export function Menu({
  items,
  label = "More",
  trigger,
  triggerClassName,
}: {
  /** Falsy entries are left out, so items can be listed conditionally. */
  items: (MenuItem | false | null | undefined)[];
  label?: string;
  /** What the button shows, instead of "⋯". */
  trigger?: ReactNode;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const shown = items.filter(Boolean) as MenuItem[];
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!shown.length) return null;
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        title={label}
        aria-expanded={open}
        className={cn(
          "flex h-8 min-w-8 items-center justify-center gap-0.5 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
          trigger && "px-1.5",
          open && "bg-accent text-foreground",
          triggerClassName,
        )}
      >
        {trigger ?? <MoreHorizontal className="h-4 w-4" />}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-1 min-w-52 rounded-lg border border-border bg-card p-1 shadow-xl shadow-black/40"
        >
          {shown.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              disabled={it.disabled}
              title={it.title}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
              className={cn(
                "flex w-full items-center gap-2 whitespace-nowrap rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:pointer-events-none disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0",
                it.danger ? "text-red-300" : "text-foreground",
              )}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
