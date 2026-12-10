import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Heart,
  Inbox,
  Library,
  Settings,
} from "lucide-react";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { cn } from "@/lib/utils";

export type ViewId =
  "spotify" | "wishlist" | "library" | "staging" | "settings";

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
}: {
  active: ViewId;
  onSelect: (id: ViewId) => void;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
}) {
  const item = (id: ViewId, label: string, Icon: NavItem["icon"]) => (
    <button
      key={id}
      onClick={() => onSelect(id)}
      className={cn(
        "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
        active === id
          ? "bg-primary/15 text-primary"
          : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
      )}
    >
      <Icon className="h-4 w-4" />
      {label}
    </button>
  );

  return (
    <aside className="flex h-full w-56 shrink-0 flex-col border-r border-border bg-card/40">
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
