import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Heart,
  Inbox,
  Library,
  Radio,
  Settings,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { cn } from "@/lib/utils";

export type ViewId =
  "spotify" | "sets" | "wishlist" | "library" | "staging" | "settings";

type NavItem = {
  id: ViewId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

// The nav follows the music's path: tracks are found (Spotify playlists), new
// downloads land in Staging, then move into the Library.
const GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Discover",
    items: [
      { id: "spotify", label: "Spotify", icon: SpotifyIcon },
      { id: "sets", label: "Sets", icon: Radio },
      { id: "wishlist", label: "Wishlist", icon: Heart },
    ],
  },
  {
    label: "Staging",
    items: [{ id: "staging", label: "Staging", icon: Inbox }],
  },
  {
    label: "Library",
    items: [{ id: "library", label: "Library", icon: Library }],
  },
];

export function Sidebar({
  active,
  onSelect,
  onBack,
  onForward,
  canBack,
  canForward,
  badges = {},
}: {
  badges?: Partial<Record<ViewId, number>>;
  active: ViewId;
  onSelect: (id: ViewId) => void;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
}) {
  // One highlight behind the nav that slides to the selected item, rather
  // than each item drawing its own background.
  const aside = useRef<HTMLElement>(null);
  const buttons = useRef(new Map<ViewId, HTMLButtonElement>());
  const [mark, setMark] = useState<{
    top: number;
    height: number;
    animate: boolean;
  } | null>(null);

  // Slide between the main items only: Settings is too far down, so moving
  // to or from it jumps instead.
  const previous = useRef(active);

  useLayoutEffect(() => {
    const slide = previous.current !== "settings" && active !== "settings";
    previous.current = active;
    const place = (animate: boolean) => {
      const el = buttons.current.get(active);
      const box = aside.current;
      if (!el || !box) return;
      const top =
        el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      setMark((m) => ({
        top,
        height: el.offsetHeight,
        animate: animate && !!m,
      }));
    };
    place(slide);
    const onResize = () => place(false);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [active]);

  const item = (id: ViewId, label: string, Icon: NavItem["icon"]) => (
    <button
      key={id}
      ref={(el) => {
        if (el) buttons.current.set(id, el);
        else buttons.current.delete(id);
      }}
      onClick={() => onSelect(id)}
      className={cn(
        "relative z-10 flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors duration-200",
        active === id
          ? "text-primary"
          : "text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
      )}
    >
      <Icon className="h-4 w-4" />
      {label}
      {!!badges[id] && (
        <span
          className="ml-auto rounded-full bg-sky-500/20 px-1.5 text-[11px] font-semibold text-sky-300"
          title="Arrived and waiting for you to check"
        >
          {badges[id]}
        </span>
      )}
    </button>
  );

  return (
    <aside
      ref={aside}
      className="relative flex h-full w-56 shrink-0 flex-col border-r border-border bg-card/40"
    >
      {mark && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute left-3 right-3 top-0 rounded-md bg-primary/15 shadow-sm shadow-primary/10",
            mark.animate &&
              "transition-[transform,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          )}
          style={{
            transform: `translateY(${mark.top}px)`,
            height: mark.height,
          }}
        />
      )}
      {/* Draggable handle for the frameless window. The extra top padding clears
          the macOS traffic-light buttons (hiddenInset parks them in the top ~28px),
          so the logo sits below them. Interactive controls sit further down. */}
      <div className="flex items-center gap-2 px-5 pb-4 pt-9 [-webkit-app-region:drag]">
        <Disc3 className="h-6 w-6 text-primary" />
        <span className="text-lg font-semibold tracking-tight">
          dj-agent-test
        </span>
      </div>
      <div className="flex items-center gap-1 px-3 pb-2">
        <button
          onClick={onBack}
          disabled={!canBack}
          title="Back"
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button
          onClick={onForward}
          disabled={!canForward}
          title="Forward"
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 pb-2">
        {GROUPS.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">
              {group.label}
            </div>
            {group.items.map((it) => item(it.id, it.label, it.icon))}
          </div>
        ))}
      </nav>
      <div className="flex flex-col gap-0.5 border-t border-border/60 px-3 py-2">
        {item("settings", "Settings", Settings)}
      </div>
      <div
        className="px-5 py-3 text-xs text-muted-foreground"
        title="Include this in bug reports"
      >
        v{__APP_VERSION__}
      </div>
    </aside>
  );
}
