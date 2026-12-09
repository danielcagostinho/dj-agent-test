import { useEffect, useReducer, useRef, useState } from "react";
import { PlayerProvider } from "@/components/PlayerProvider";
import { Sidebar, type ViewId } from "@/components/Sidebar";
import { api } from "@/lib/api";
import { LibraryView } from "@/views/Library";
import { OnboardingView } from "@/views/Onboarding";
import { SettingsView } from "@/views/Settings";
import { StagingView } from "@/views/Staging";

const VIEWS: ViewId[] = ["library", "staging", "settings"];

export default function App() {
  const [view, setView] = useState<ViewId | null>(null);
  const [libraryQuery, setLibraryQuery] = useState("");
  // First run: the welcome flow, full-screen, until a library folder is saved.
  const [onboarding, setOnboarding] = useState(false);

  // Browser-style view history for the back/forward buttons. Refs (not state) so
  // the closures always see the latest; `bump` re-renders for the enabled state.
  const histRef = useRef<ViewId[]>([]);
  const hiRef = useRef(-1);
  const [, bump] = useReducer((x) => x + 1, 0);

  function pushView(v: ViewId) {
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

  // First run (no library folder) → the welcome flow. Otherwise restore the last
  // view from a previous session, defaulting to Library.
  useEffect(() => {
    api
      .settings()
      .then((s) => {
        if (!s.library_path) {
          setOnboarding(true);
          return pushView("library");
        }
        const saved = localStorage.getItem("dj-view") as ViewId | null;
        pushView(saved && VIEWS.includes(saved) ? saved : "library");
      })
      // Couldn't read settings (e.g. the sidecar was still starting): Setup is the
      // safe landing, since it works whether or not folders are already chosen.
      .catch(() => pushView("settings"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remember the current view across refreshes/restarts.
  useEffect(() => {
    if (view) localStorage.setItem("dj-view", view);
  }, [view]);

  if (view === null) return <div className="h-full w-full bg-background" />;

  if (onboarding) {
    return (
      <>
        <div className="fixed inset-x-0 top-0 z-30 h-7 [-webkit-app-region:drag]" />
        <OnboardingView onFinish={() => setOnboarding(false)} />
      </>
    );
  }

  return (
    <PlayerProvider>
      <div className="flex h-full w-full motion-safe:animate-appear">
        {/* The window is frameless (titleBarStyle: hiddenInset), so it can only be
            moved by an -webkit-app-region: drag zone. This slim top strip is that
            handle; it sits above every view's header (titles start at pt-7) and
            below any overlay, so it never blocks a control. */}
        <div className="fixed inset-x-0 top-0 z-30 h-7 [-webkit-app-region:drag]" />
        <Sidebar
          active={view}
          onSelect={pushView}
          onBack={goBack}
          onForward={goForward}
          canBack={hiRef.current > 0}
          canForward={hiRef.current < histRef.current.length - 1}
        />
        <main className="min-w-0 flex-1">
          {view === "settings" && <SettingsView onDone={() => pushView("library")} />}
          {view === "library" && (
            <LibraryView
              query={libraryQuery}
              onQueryChange={setLibraryQuery}
              onOpenSettings={() => pushView("settings")}
            />
          )}
          {view === "staging" && <StagingView onOpenSettings={() => pushView("settings")} />}
        </main>
      </div>
    </PlayerProvider>
  );
}
