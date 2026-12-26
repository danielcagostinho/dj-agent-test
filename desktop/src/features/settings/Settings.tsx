import { useFeatures } from "@/lib/useFeatures";
import { ExperimentalSettings } from "@/features/soulseek/Soulseek";
import { ArrowRight, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { AccountSettings } from "@/features/account/AccountSettings";
import { ReportProblem } from "@/features/feedback/ReportProblem";
import { RekordboxSettings } from "@/features/rekordbox/RekordboxSettings";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useSpotify } from "@/features/spotify/useSpotify";
import { useStoredState } from "@/lib/useStoredState";
import { cn } from "@/lib/utils";

function PathRow({
  label,
  hint,
  value,
  placeholder,
  onPick,
}: {
  label: string;
  hint: string;
  value: string | null;
  placeholder: string;
  onPick: () => void;
}) {
  return (
    <div>
      <label className="block text-xs text-muted-foreground">{label}</label>
      <p className="mb-1.5 mt-0.5 text-xs text-muted-foreground/70">{hint}</p>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 truncate rounded-md border border-input bg-background px-3 py-2 text-sm text-muted-foreground">
          {value || placeholder}
        </div>
        <Button variant="outline" onClick={onPick}>
          <FolderOpen className="h-4 w-4" /> Choose…
        </Button>
      </div>
    </div>
  );
}

function SpotifySettings() {
  const sp = useSpotify();
  return (
    <div className="mt-8 space-y-2">
      <label className="block text-xs text-muted-foreground">Spotify</label>
      <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-card p-4 text-sm">
        <span className="flex items-center gap-3 text-muted-foreground">
          <SpotifyIcon className="h-5 w-5" />
          {sp.connected
            ? `Connected as ${sp.user?.display_name ?? "your account"}.`
            : sp.waiting
              ? "Waiting for you to approve in your browser…"
              : "Not connected. Connect to see and edit your playlists."}
        </span>
        {sp.connected ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void sp.disconnect()}
          >
            Disconnect
          </Button>
        ) : sp.waiting ? (
          <Button variant="ghost" size="sm" onClick={sp.cancel}>
            Cancel
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={() => void sp.connect()}>
            Connect
          </Button>
        )}
      </div>
      {sp.error && <p className="text-sm text-red-300">{sp.error}</p>}
      {sp.problem && !sp.waiting && !sp.connected && (
        <ReportProblem problem={sp.problem} />
      )}
    </div>
  );
}

const TABS = [
  "account",
  "folders",
  "privacy",
  "rekordbox",
  "spotify",
  "experimental",
] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  account: "Account",
  folders: "Folders",
  privacy: "Privacy",
  rekordbox: "Rekordbox",
  spotify: "Spotify",
  experimental: "Experimental",
};

export function SettingsView({ onDone }: { onDone?: () => void }) {
  const { features } = useFeatures();
  const [chosen, setTab] = useStoredState<Tab>(
    "dj-settings-tab",
    "folders",
    TABS,
  );
  const tabs = TABS.filter((t) => t !== "spotify" || features.spotify);
  const tab = tabs.includes(chosen) ? chosen : "folders";
  const [library, setLibrary] = useState<string | null>(null);
  const [staging, setStaging] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        setLibrary(s.library_path);
        // No library yet: that's the first thing to do.
        if (!s.library_path) setTab("folders");
        setStaging(s.staging_path);
        setHistory(s.history_enabled);
      })
      .catch(() => {});
  }, []);

  async function save() {
    setErr(null);
    try {
      await api.saveFolders({
        library_path: library ?? undefined,
        staging_path: staging ?? undefined,
      });
      onDone?.();
    } catch (e) {
      setErr(`Couldn’t save — check the folders exist. (${e})`);
    }
  }

  // Saved on its own, straight away, so it doesn't depend on the folders' Save.
  async function toggleHistory(on: boolean) {
    setErr(null);
    setHistory(on);
    try {
      const s = await api.setHistory(on);
      setHistory(s.history_enabled);
    } catch (e) {
      setHistory(!on);
      setErr(`Couldn’t save the history setting. (${e})`);
    }
  }

  // Leaves the field untouched if the dialog is cancelled.
  async function choose(set: (p: string) => void) {
    const p = await api.pickFolder();
    if (p) set(p);
  }

  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col px-8 py-8">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      </header>

      <div
        role="tablist"
        aria-label="Settings"
        className="mb-6 flex gap-1 border-b border-border"
      >
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              "-mb-px border-b-2 px-3 pb-2 text-sm transition-colors",
              tab === t
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      {/* Each section brings its own top margin for the long page it was:
          not needed at the top of a tab. */}
      <div
        role="tabpanel"
        className="min-h-0 flex-1 overflow-auto [&>*:first-child]:mt-0"
      >
        {tab === "folders" && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Where your music lives, and where new downloads land.
            </p>
            <PathRow
              label="Library folder"
              hint="Your music collection — the tracks you play from."
              value={library}
              placeholder="Not set"
              onPick={() => void choose(setLibrary)}
            />
            <PathRow
              label="Staging folder"
              hint="The folder you download new music to, before it goes into your library."
              value={staging}
              placeholder="Not set"
              onPick={() => void choose(setStaging)}
            />
          </div>
        )}

        {tab === "privacy" && (
          <div className="space-y-2">
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-4">
              <input
                type="checkbox"
                checked={history}
                onChange={(e) => void toggleHistory(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
              />
              <span>
                <span className="block text-sm font-medium text-foreground">
                  Keep a history of tracks I add and play
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">
                  Stored only on this computer and never sent anywhere. Turning
                  it off stops recording; what’s already recorded stays in
                  ~/.dj-agent-test-app/history.jsonl.
                </span>
              </span>
            </label>
          </div>
        )}
        {tab === "account" && <AccountSettings />}
        {tab === "rekordbox" && <RekordboxSettings />}
        {tab === "spotify" && <SpotifySettings />}
        {tab === "experimental" && <ExperimentalSettings />}
        {err && <p className="mt-4 text-sm text-red-300">{err}</p>}
      </div>

      {tab === "folders" && (
        <div className="mt-6 flex items-center justify-end border-t border-border pt-4">
          <Button onClick={() => void save()} disabled={!library}>
            Save <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}
