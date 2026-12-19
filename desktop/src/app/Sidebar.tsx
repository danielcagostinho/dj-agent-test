import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Download,
  Heart,
  Inbox,
  ArrowDownToLine,
  Loader2,
  Library,
  Radio,
  RefreshCw,
  Search,
  Settings,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { keepsDownloads } from "@/features/soulseek/keepsDownloads";
import { api } from "@/lib/api";
import { useFeatures } from "@/lib/useFeatures";
import { cn } from "@/lib/utils";
import { usePolling } from "@/lib/usePolling";

export type ViewId =
  | "spotify"
  | "sets"
  | "wishlist"
  | "soulseek"
  | "library"
  | "staging"
  | "settings";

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
  downloads,
  downloadsOpen = false,
  onOpenDownloads,
}: {
  /** The Downloads panel is open (the item shows as on). */
  downloadsOpen?: boolean;
  badges?: Partial<Record<ViewId, number>>;
  /** Soulseek downloads on their way, and arrived ones waiting to be checked. */
  downloads?: { active: number; waiting: number };
  onOpenDownloads?: () => void;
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
  // Soulseek (a feature flag) goes in Discover when it's on.
  const { features } = useFeatures();
  // Spotify (a feature flag, off for now): without it the page is Search,
  // itself behind the "search" flag; with neither, there's no page.
  const withSpotify = GROUPS.map((g) => ({
    ...g,
    items: g.items
      .filter(
        (it) => it.id !== "spotify" || features.spotify || features.search,
      )
      .map((it) =>
        it.id === "spotify" && !features.spotify
          ? { ...it, label: "Search", icon: Search }
          : it,
      ),
  }));
  const groups = withSpotify.map((g) =>
    g.label === "Discover" && features.soulseek
      ? {
          ...g,
          items: [
            ...g.items,
            { id: "soulseek" as const, label: "Soulseek", icon: Download },
          ],
        }
      : g,
  );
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

  // A newer release: checked at launch and every 15 minutes.
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(
    null,
  );
  usePolling(
    async () => {
      const u = await api.update(__APP_VERSION__);
      setUpdate(
        u.available && u.version && u.url
          ? { version: u.version, url: u.url }
          : null,
      );
    },
    15 * 60 * 1000,
    { immediate: true },
  );

  // Windows: a newer version downloaded in the background, ready to install.
  const [ready, setReady] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    const bridge = window.djAgent;
    void bridge?.updateReady?.().then((v) => v && setReady(v));
    return bridge?.onUpdateReady?.(setReady);
  }, []);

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
        {groups.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60">
              {group.label}
            </div>
            {group.items.map((it) => item(it.id, it.label, it.icon))}
          </div>
        ))}
      </nav>
      <div className="flex flex-col gap-0.5 border-t border-border/60 px-3 py-2">
        {features.soulseek && onOpenDownloads && (
          <button
            {...keepsDownloads}
            onClick={onOpenDownloads}
            aria-pressed={downloadsOpen}
            title={downloadsOpen ? "Close Downloads" : "Open Downloads"}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
              downloadsOpen
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground",
            )}
          >
            <ArrowDownToLine className="h-4 w-4" />
            Downloads
            {!!downloads?.active && (
              <span
                className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground"
                title="Downloading"
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                {downloads.active}
              </span>
            )}
            {!!downloads?.waiting && (
              <span
                className={cn(
                  "rounded-full bg-sky-500/20 px-1.5 text-[11px] font-semibold text-sky-300",
                  !downloads.active && "ml-auto",
                )}
                title="In Staging, waiting for you to check"
              >
                {downloads.waiting}
              </span>
            )}
          </button>
        )}
        {item("settings", "Settings", Settings)}
      </div>
      {ready ? (
        <button
          type="button"
          disabled={installing}
          onClick={() => {
            setInstalling(true);
            void window.djAgent?.installUpdate?.();
          }}
          title={`Installs v${ready} and reopens the app (you have v${__APP_VERSION__})`}
          className="mx-3 mb-3 flex items-center gap-2 rounded-md bg-sky-500/15 px-2 py-1.5 text-left text-xs text-sky-300 hover:bg-sky-500/25 disabled:opacity-60"
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5 shrink-0", installing && "animate-spin")}
          />
          <span className="min-w-0">
            {installing ? "Updating…" : `Restart to update to v${ready}`}
            <span className="block text-[10px] text-sky-300/70">
              You have v{__APP_VERSION__}
            </span>
          </span>
        </button>
      ) : update ? (
        <a
          href={update.url}
          target="_blank"
          rel="noreferrer"
          title={`Download v${update.version} (you have v${__APP_VERSION__})`}
          className="mx-3 mb-3 flex items-center gap-2 rounded-md bg-sky-500/15 px-2 py-1.5 text-xs text-sky-300 hover:bg-sky-500/25"
        >
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">
            Update available: v{update.version}
            <span className="block text-[10px] text-sky-300/70">
              You have v{__APP_VERSION__}
            </span>
          </span>
        </a>
      ) : (
        <div
          className="px-5 py-3 text-xs text-muted-foreground"
          title="Include this in bug reports"
        >
          v{__APP_VERSION__}
        </div>
      )}
    </aside>
  );
}
