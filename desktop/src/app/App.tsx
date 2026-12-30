import { useEffect, useReducer, useRef, useState } from "react";
import { ArrivalToast } from "@/features/wishlist/ArrivalToast";
import { PlayerProvider } from "@/features/player/PlayerProvider";
import { SetPlayerProvider } from "@/features/sets/SetPlayer";
import { Sidebar, type ViewId } from "@/app/Sidebar";
import { TracklistsPanel } from "@/features/tracklists/TracklistsPanel";
import { SETS_CHANGED } from "@/features/sets/SetPlayer";
import { SoulseekFoundToast, SoulseekView } from "@/features/soulseek/Soulseek";
import { useSoulseekFinds } from "@/features/soulseek/useSoulseekFinds";
import { setsApi } from "@/features/sets/api";
import { OPEN_SOULSEEK } from "@/features/soulseek/api";
import { OPEN_1001, type TracklistsTarget } from "@/features/tracklists/api";
import { api } from "@/lib/api";
import { OPEN_SET, openSet } from "@/features/sets/openSet";
import { OPEN_IN_LIBRARY } from "@/features/library/openInLibrary";
import { useWishlistArrivals } from "@/features/wishlist/useWishlistArrivals";
import { LibraryView } from "@/features/library/Library";
import { accountApi } from "@/features/account/api";
import { UpdateRequired, useUpdateRequired } from "@/app/UpdateRequired";
import {
  ONBOARDING_STEPS,
  OnboardingView,
  type StepId,
} from "@/features/settings/Onboarding";
import { SetsView } from "@/features/sets/Sets";
import { SettingsView } from "@/features/settings/Settings";
import { SearchView } from "@/features/search/Search";
import { WishlistView } from "@/features/wishlist/Wishlist";
import { StagingView } from "@/features/staging/Staging";
import { readStored, writeStored } from "@/lib/stored";
import { DownloadsDrawer } from "@/features/soulseek/DownloadsPanel";
import { useTransfers } from "@/features/soulseek/useTransfers";
import { TransfersContext } from "@/features/soulseek/transfers";
import { OPEN_DOWNLOADS } from "@/features/soulseek/api";

const VIEWS: ViewId[] = [
  "search",
  "sets",
  "wishlist",
  "library",
  "staging",
  "settings",
];

export default function App() {
  const [view, setView] = useState<ViewId | null>(null);
  const updateRequired = useUpdateRequired();
  const [libraryQuery, setLibraryQuery] = useState("");
  // Onboarding steps still to show: all of them on a first run, only new ones after
  // an upgrade (settings survive reinstalls; see onboarding_completed). Empty = none.
  const [pending, setPending] = useState<StepId[]>([]);
  // Wished-for tracks that turned up in staging or the library.
  const arrivals = useWishlistArrivals();
  const finds = useSoulseekFinds();
  // Soulseek downloads, followed into Staging (the Downloads panel).
  const transfers = useTransfers();
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  useEffect(() => {
    const open = () => {
      setDownloadsOpen(true);
      void transfers.reload();
    };
    window.addEventListener(OPEN_DOWNLOADS, open);
    return () => window.removeEventListener(OPEN_DOWNLOADS, open);
  }, [transfers.reload]);
  // 1001Tracklists, shown over the main area when opened from anywhere.
  const [tracklistsOpen, setTracklistsOpen] = useState(false);
  // Where it was opened from: a set or the wishlist can import a tracklist.
  const [tracklistsTarget, setTracklistsTarget] =
    useState<TracklistsTarget | null>(null);
  useEffect(() => {
    const open = (e: Event) => {
      setTracklistsTarget((e as CustomEvent<TracklistsTarget | null>).detail);
      setTracklistsOpen(true);
    };
    window.addEventListener(OPEN_1001, open);
    return () => window.removeEventListener(OPEN_1001, open);
  }, []);
  // The Soulseek page, at a search started from the wishlist.
  const [soulseekSearch, setSoulseekSearch] = useState<string | null>(null);
  useEffect(() => {
    const open = (e: Event) => {
      setSoulseekSearch((e as CustomEvent<string | null>).detail);
      pushView("soulseek");
    };
    window.addEventListener(OPEN_SOULSEEK, open);
    return () => window.removeEventListener(OPEN_SOULSEEK, open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Opening a saved set from elsewhere (a track's "Seen in sets").
  useEffect(() => {
    const go = () => pushView("sets");
    window.addEventListener(OPEN_SET, go);
    return () => window.removeEventListener(OPEN_SET, go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Showing a track in the Library from elsewhere (a set's track you own).
  useEffect(() => {
    const go = () => pushView("library");
    window.addEventListener(OPEN_IN_LIBRARY, go);
    return () => window.removeEventListener(OPEN_IN_LIBRARY, go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A tracklist imported for the wishlist: its paste panel opens with it.
  const [wishlistImport, setWishlistImport] = useState<{
    text: string;
    url: string;
  } | null>(null);

  async function importTracklist(text: string, url: string) {
    const target = tracklistsTarget;
    setTracklistsOpen(false);
    if (target?.kind === "set") {
      await setsApi.setTracklist(target.setId, text, url, "1001");
      window.dispatchEvent(new Event(SETS_CHANGED));
    } else if (target?.kind === "wishlist") {
      setWishlistImport({ text, url });
      pushView("wishlist");
    }
  }

  async function saveTracklist(text: string, url: string) {
    const { set } = await setsApi.from1001(text, url);
    openSet(set.id);
  }

  // Browser-style view history for the back/forward buttons. Refs (not state) so
  // the closures always see the latest; `bump` re-renders for the enabled state.
  const histRef = useRef<ViewId[]>([]);
  const hiRef = useRef(-1);
  const [, bump] = useReducer((x) => x + 1, 0);

  function pushView(v: ViewId) {
    setTracklistsOpen(false);
    setView(v);
    const trimmed = histRef.current.slice(0, hiRef.current + 1);
    if (trimmed[trimmed.length - 1] !== v) trimmed.push(v);
    histRef.current = trimmed;
    hiRef.current = trimmed.length - 1;
    bump();
  }

  function goBack() {
    if (hiRef.current > 0) {
      hiRef.current -= 1;
      setView(histRef.current[hiRef.current]);
      bump();
    }
  }

  function goForward() {
    if (hiRef.current < histRef.current.length - 1) {
      hiRef.current += 1;
      setView(histRef.current[hiRef.current]);
      bump();
    }
  }

  // Show any onboarding steps not yet done (a missing library folder always needs
  // its step, and so does signing in while not signed in: it's required). Then
  // restore the last view from a previous session, defaulting to Library.
  useEffect(() => {
    Promise.all([api.settings(), accountApi.status().catch(() => null)])
      .then(([s, account]) => {
        const done = new Set(s.onboarding_completed ?? []);
        if (account && !account.signed_in) done.delete("account");
        setPending(
          ONBOARDING_STEPS.filter(
            (id) => !done.has(id) || (id === "library" && !s.library_path),
          ),
        );
        if (!s.library_path) return pushView("library");
        pushView(readStored(localStorage, "dj-view", "library", VIEWS));
      })
      // Couldn't read settings (e.g. the sidecar was still starting): Setup is the
      // safe landing, since it works whether or not folders are already chosen.
      .catch(() => pushView("settings"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Looking at the wishlist is seeing the arrivals: no need to announce them.
  useEffect(() => {
    if (view === "wishlist" && arrivals.fresh.length) arrivals.dismiss();
  }, [view, arrivals.fresh.length, arrivals.dismiss]);

  // Remember the current view across refreshes/restarts.
  useEffect(() => {
    if (view) writeStored(localStorage, "dj-view", view);
  }, [view]);

  if (updateRequired) return <UpdateRequired version={updateRequired} />;

  if (view === null) return <div className="h-full w-full bg-background" />;

  if (pending.length > 0) {
    return (
      <>
        <div className="fixed inset-x-0 top-0 z-drag h-7 [-webkit-app-region:drag]" />
        <OnboardingView steps={pending} onFinish={() => setPending([])} />
      </>
    );
  }

  return (
    <PlayerProvider>
      <TransfersContext.Provider value={transfers}>
        <SetPlayerProvider onExpand={() => pushView("sets")}>
          <div className="relative flex h-full w-full motion-safe:animate-appear">
            {/* The window is frameless (titleBarStyle: hiddenInset), so it can only be
            moved by an -webkit-app-region: drag zone. This slim top strip is that
            handle; it sits above every view's header (titles start at pt-7) and
            below any overlay, so it never blocks a control. */}
            <div className="fixed inset-x-0 top-0 z-drag h-7 [-webkit-app-region:drag]" />
            <Sidebar
              active={view}
              onSelect={pushView}
              onBack={goBack}
              onForward={goForward}
              canBack={hiRef.current > 0}
              canForward={hiRef.current < histRef.current.length - 1}
              badges={{ wishlist: arrivals.waiting.length }}
              downloads={{
                active: transfers.active,
                waiting: transfers.waiting,
              }}
              downloadsOpen={downloadsOpen}
              onOpenDownloads={() => setDownloadsOpen((o) => !o)}
            />
            <main className="relative min-w-0 flex-1">
              {tracklistsOpen ? (
                <TracklistsPanel
                  target={tracklistsTarget}
                  onImport={(text, url) => void importTracklist(text, url)}
                  onClose={() => setTracklistsOpen(false)}
                />
              ) : (
                view === "tracklists" && (
                  // The Tracklists page: browse 1001Tracklists, save one as a set.
                  <TracklistsPanel
                    target={{ kind: "save" }}
                    onImport={saveTracklist}
                    onClose={goBack}
                  />
                )
              )}
              {view === "settings" && (
                <SettingsView onDone={() => pushView("library")} />
              )}
              {view === "library" && (
                <LibraryView
                  query={libraryQuery}
                  onQueryChange={setLibraryQuery}
                  onOpenSettings={() => pushView("settings")}
                />
              )}
              {view === "staging" && (
                <StagingView onOpenSettings={() => pushView("settings")} />
              )}
              {view === "search" && <SearchView />}
              {view === "sets" && <SetsView />}
              {view === "soulseek" && (
                <SoulseekView
                  searchId={soulseekSearch}
                  onOpenSettings={() => pushView("settings")}
                />
              )}
              {view === "wishlist" && (
                <WishlistView
                  onReviewed={() => void arrivals.check()}
                  pendingImport={wishlistImport}
                  onImportOpened={() => setWishlistImport(null)}
                />
              )}
            </main>
            <DownloadsDrawer
              open={downloadsOpen}
              transfers={transfers}
              onClose={() => setDownloadsOpen(false)}
            />
            <ArrivalToast
              items={arrivals.fresh}
              onReview={() => {
                arrivals.dismiss();
                pushView("wishlist");
              }}
              onDismiss={arrivals.dismiss}
            />
            <SoulseekFoundToast
              items={finds.fresh}
              onOpen={() => {
                finds.dismiss();
                pushView("wishlist");
              }}
              onDismiss={finds.dismiss}
            />
          </div>
        </SetPlayerProvider>
      </TransfersContext.Provider>
    </PlayerProvider>
  );
}
