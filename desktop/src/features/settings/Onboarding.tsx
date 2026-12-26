import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Disc3,
  FolderOpen,
  History,
  Inbox,
  Library,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { type AccountStatus, accountApi } from "@/features/account/api";
import { SignInForm } from "@/features/account/SignIn";
import { ReportProblem } from "@/features/feedback/ReportProblem";
import { SpotifyIcon } from "@/components/SpotifyIcon";
import { Button } from "@/components/ui/button";
import { type DownloadFormat, api } from "@/lib/api";
import { DownloadPrefsFields } from "@/features/settings/DownloadPrefs";
import { useSpotify } from "@/features/spotify/useSpotify";
import { cn } from "@/lib/utils";

/** Every onboarding step, in order. A step's id is recorded once the user gets
    past it, so a later version shows only steps added since. Never rename an id. */
export const ONBOARDING_STEPS = [
  "welcome",
  "account",
  "library",
  "staging",
  "downloads",
  "privacy",
  "spotify",
] as const;
export type StepId = (typeof ONBOARDING_STEPS)[number];
type FlowStep = StepId | "done";

const LABELS: Record<FlowStep, string> = {
  welcome: "Welcome",
  account: "Sign in",
  library: "Library",
  staging: "Staging",
  downloads: "Downloads",
  privacy: "Privacy",
  spotify: "Spotify",
  done: "Done",
};

// Must match the fade-out duration in tailwind.config.js.
const FADE_OUT_MS = 150;
const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function Stepper({ flow, step }: { flow: FlowStep[]; step: number }) {
  return (
    <div className="mb-10 flex items-center">
      {flow.map((id, i) => (
        <div key={id} className="flex flex-1 items-center last:flex-none">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                i === step
                  ? "bg-primary text-primary-foreground"
                  : i < step
                    ? "bg-primary/20 text-primary"
                    : "border border-border text-muted-foreground",
              )}
            >
              {i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span
              className={cn(
                "text-sm",
                i === step ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {LABELS[id]}
            </span>
          </div>
          {i < flow.length - 1 && (
            <div className="mx-3 h-px flex-1 bg-border" />
          )}
        </div>
      ))}
    </div>
  );
}

function Feature({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-3">
      <div className="mt-0.5 text-primary">{icon}</div>
      <div>
        <div className="text-sm font-medium text-foreground">{title}</div>
        <div className="text-sm text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

/** Counts the audio files in a chosen folder, so people can tell they picked the right one. */
function TrackCount({ path, emptyHint }: { path: string; emptyHint: string }) {
  const [count, setCount] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setCount(null);
    setFailed(false);
    api
      .folderPreview(path)
      .then((r) => live && setCount(r.tracks))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [path]);

  if (failed)
    return <p className="text-sm text-red-300">Couldn’t read that folder.</p>;
  if (count === null)
    return <p className="text-sm text-muted-foreground">Counting tracks…</p>;
  if (count === 0) {
    return (
      <p className="flex items-center gap-1.5 text-sm text-amber-300">
        <AlertTriangle className="h-4 w-4 shrink-0" /> {emptyHint}
      </p>
    );
  }
  return (
    <p className="flex items-center gap-1.5 text-sm text-emerald-300">
      <Check className="h-4 w-4 shrink-0" /> {count.toLocaleString()}{" "}
      {count === 1 ? "track" : "tracks"} found
    </p>
  );
}

function FolderPicker({
  value,
  onPick,
  emptyHint,
}: {
  value: string | null;
  onPick: () => void;
  emptyHint: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 truncate rounded-md border border-input bg-background px-3 py-2 text-sm text-muted-foreground">
          {value || "No folder chosen"}
        </div>
        <Button variant="outline" onClick={onPick}>
          <FolderOpen className="h-4 w-4" /> Choose…
        </Button>
      </div>
      {value && <TrackCount path={value} emptyHint={emptyHint} />}
    </div>
  );
}

/** Optional: connect Spotify. Signing in happens in the browser. */
function SpotifyStep({
  onBack,
  onNext,
  canGoBack,
}: {
  onBack: () => void;
  onNext: () => void;
  canGoBack: boolean;
}) {
  const sp = useSpotify();
  return (
    <section className="space-y-6">
      <div className="flex items-center gap-3">
        <SpotifyIcon className="h-7 w-7" />
        <h1 className="text-2xl font-semibold tracking-tight">
          Connect Spotify?
        </h1>
      </div>
      <p className="text-sm text-muted-foreground">
        Optional. See your Spotify playlists in the app, which tracks you
        already have, and add or remove tracks. You sign in on Spotify’s site in
        your browser; the app never sees your password. You can connect or
        disconnect any time in Settings.
      </p>
      <div className="rounded-lg border border-border bg-card p-4 text-sm">
        {sp.connected ? (
          <p className="flex items-center gap-2 text-emerald-300">
            <Check className="h-4 w-4" /> Connected as {sp.user?.display_name}
          </p>
        ) : sp.waiting ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Waiting for you to
            approve in your browser…
          </p>
        ) : (
          <Button variant="outline" onClick={() => void sp.connect()}>
            <SpotifyIcon /> Connect Spotify
          </Button>
        )}
        {sp.error && <p className="mt-2 text-red-300">{sp.error}</p>}
        {sp.problem && !sp.waiting && !sp.connected && (
          <div className="mt-3">
            <ReportProblem problem={sp.problem} />
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        This test build can connect a limited number of Spotify accounts. If
        yours isn’t on the list, Spotify will refuse the sign-in; just skip this
        step.
      </p>
      <div className="flex justify-between">
        <Button
          variant="ghost"
          className="-ml-4"
          onClick={onBack}
          disabled={!canGoBack}
        >
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <Button variant={sp.connected ? "default" : "ghost"} onClick={onNext}>
          {sp.connected ? "Next" : "Skip"} <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </section>
  );
}

/** Onboarding: welcome, pick the library and (optionally) staging folders, choose
    whether to keep a local history (opt-in), done. Shows only `steps`: all of them
    on a first run, just the new ones after an upgrade. */
export function OnboardingView({
  steps,
  onFinish,
}: {
  steps: StepId[];
  onFinish: () => void;
}) {
  const flow: FlowStep[] = [...steps, "done"];
  const returning = !steps.includes("welcome");
  const [step, setStepNow] = useState(0);
  const cur = flow[step];
  // True while the current step fades out, before the next one fades in.
  const [leaving, setLeaving] = useState(false);
  const [closing, setClosing] = useState(false);
  const [library, setLibrary] = useState<string | null>(null);
  const [staging, setStaging] = useState<string | null>(null);
  const [history, setHistory] = useState(false); // opt-in: starts unticked
  const [prefs, setPrefs] = useState<{
    format: DownloadFormat;
    extended: boolean;
  }>({
    format: "lossless",
    extended: false,
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Fade the current step out, then swap in the next (which fades itself in).
  function goTo(next: number) {
    if (reducedMotion()) return setStepNow(next);
    setLeaving(true);
    window.setTimeout(() => {
      setStepNow(next);
      setLeaving(false);
    }, FADE_OUT_MS);
  }

  function finish() {
    if (reducedMotion()) return onFinish();
    setClosing(true);
    window.setTimeout(onFinish, FADE_OUT_MS);
  }

  const back = () => goTo(step - 1);

  // Leave the current step for good: record it as done (best-effort; worst case
  // it's shown again next launch), then move on.
  function next() {
    if (cur !== "done") api.completeOnboarding([cur]).catch(() => {});
    goTo(step + 1);
  }

  async function choose(set: (p: string) => void) {
    const p = await api.pickFolder();
    if (p) set(p);
  }

  // Each folder is saved as its step is left, so quitting halfway keeps it.
  async function save(work: () => Promise<unknown>, failure: string) {
    setErr(null);
    setSaving(true);
    try {
      await work();
      next();
    } catch (e) {
      setErr(`${failure} (${e})`);
    } finally {
      setSaving(false);
    }
  }

  const saveLibrary = () =>
    save(
      () => api.saveFolders({ library_path: library ?? undefined }),
      "Couldn’t save. Check the folder still exists.",
    );
  const saveStaging = () =>
    save(
      () => api.saveFolders({ staging_path: staging ?? undefined }),
      "Couldn’t save. Check the folder still exists.",
    );
  const savePrefs = () =>
    save(() => api.setDownloadPrefs(prefs), "Couldn’t save those choices.");
  const saveHistory = () =>
    save(() => api.setHistory(history), "Couldn’t save that choice.");

  return (
    <div
      className={cn(
        "flex h-full w-full items-center justify-center overflow-auto bg-background px-8 py-12",
        "motion-safe:animate-fade-in",
        closing && "motion-safe:animate-fade-out",
      )}
    >
      <div className="w-full max-w-xl">
        {returning && step === 0 && (
          <p className="mb-6 rounded-md border border-primary/30 bg-primary/10 px-4 py-2 text-sm text-primary">
            Welcome back! This version has something new to set up.
          </p>
        )}
        <Stepper flow={flow} step={step} />
        <div
          key={step}
          className={cn(
            "motion-safe:animate-fade-in",
            leaving && "pointer-events-none motion-safe:animate-fade-out",
          )}
        >
          {cur === "welcome" && (
            <section className="space-y-6">
              <div className="flex items-center gap-3">
                <Disc3 className="h-9 w-9 text-primary" />
                <h1 className="text-3xl font-semibold tracking-tight">
                  Welcome to dj-agent
                </h1>
              </div>
              <p className="text-muted-foreground">
                Thanks for testing! This early build lets you browse and play
                your DJ library in one place. Setup takes under a minute.
              </p>
              <div className="space-y-4 rounded-lg border border-border bg-card p-5">
                <Feature
                  icon={<Library className="h-5 w-5" />}
                  title="Your library, organised"
                >
                  Every track in your music folder, with artist, title and
                  version read from the filename. Search, sort and see album
                  art.
                </Feature>
                <Feature
                  icon={<Inbox className="h-5 w-5" />}
                  title="New downloads in one spot"
                >
                  See what just landed in your downloads folder before you file
                  it away.
                </Feature>
                <Feature
                  icon={<Disc3 className="h-5 w-5" />}
                  title="Play anything"
                >
                  Preview any track with a frequency-coloured waveform.
                </Feature>
                <Feature
                  icon={<ShieldCheck className="h-5 w-5" />}
                  title="Your files stay untouched"
                >
                  The app only reads your music. It never renames, retags, moves
                  or deletes anything.
                </Feature>
              </div>
              <div className="flex justify-end">
                <Button onClick={next}>
                  Get started <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </section>
          )}

          {cur === "account" && (
            <AccountStep onBack={back} onNext={next} canGoBack={step > 0} />
          )}

          {cur === "library" && (
            <section className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  Where’s your music?
                </h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  Pick the folder your music collection lives in. Subfolders are
                  included.
                </p>
              </div>
              <FolderPicker
                value={library}
                onPick={() => void choose(setLibrary)}
                emptyHint="No audio files found (MP3, FLAC, WAV or AIFF). Is this the right folder?"
              />
              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  className="-ml-4"
                  onClick={back}
                  disabled={step === 0}
                >
                  <ArrowLeft className="h-4 w-4" /> Back
                </Button>
                <Button
                  onClick={() => void saveLibrary()}
                  disabled={!library || saving}
                >
                  Next <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </section>
          )}

          {cur === "staging" && (
            <section className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  Where do new downloads land?
                </h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  Optional. Pick the folder you download new music to, and the
                  Staging tab will show what’s arrived. You can set this later
                  in Settings.
                </p>
              </div>
              <FolderPicker
                value={staging}
                onPick={() => void choose(setStaging)}
                emptyHint="No audio files in here yet. That’s fine if nothing’s downloaded."
              />
              {err && <p className="text-sm text-red-300">{err}</p>}
              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  className="-ml-4"
                  onClick={back}
                  disabled={saving}
                >
                  <ArrowLeft className="h-4 w-4" /> Back
                </Button>
                <div className="flex gap-2">
                  <Button variant="ghost" onClick={next} disabled={saving}>
                    Skip
                  </Button>
                  <Button
                    onClick={() => void saveStaging()}
                    disabled={!staging || saving}
                  >
                    Next <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </section>
          )}

          {cur === "downloads" && (
            <section className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  What should downloads be?
                </h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  When you look for a track on Soulseek, the app recommends the
                  file that fits best. You can change this later in Settings.
                </p>
              </div>
              <DownloadPrefsFields
                format={prefs.format}
                extended={prefs.extended}
                onChange={(change) => setPrefs((p) => ({ ...p, ...change }))}
              />
              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  className="-ml-4"
                  onClick={back}
                  disabled={step === 0}
                >
                  <ArrowLeft className="h-4 w-4" /> Back
                </Button>
                <Button onClick={() => void savePrefs()} disabled={saving}>
                  Next <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </section>
          )}

          {cur === "privacy" && (
            <section className="space-y-6">
              <div className="flex items-center gap-3">
                <History className="h-7 w-7 text-primary" />
                <h1 className="text-2xl font-semibold tracking-tight">
                  Keep a private history?
                </h1>
              </div>
              <p className="text-sm text-muted-foreground">
                The app can keep a log of the tracks you add and play. Later
                features, like a year in review of your collecting, are built
                from it. It’s off unless you turn it on.
              </p>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-4">
                <input
                  type="checkbox"
                  checked={history}
                  onChange={(e) => setHistory(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
                />
                <span>
                  <span className="block text-sm font-medium text-foreground">
                    Keep a history of tracks I add and play
                  </span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    Stored only on this computer and never sent anywhere. It
                    records each track’s artist, title and version, not where
                    your files are. You can turn it off any time in Settings.
                  </span>
                </span>
              </label>
              {err && <p className="text-sm text-red-300">{err}</p>}
              <div className="flex justify-between">
                <Button
                  variant="ghost"
                  className="-ml-4"
                  onClick={back}
                  disabled={saving}
                >
                  <ArrowLeft className="h-4 w-4" /> Back
                </Button>
                <Button onClick={() => void saveHistory()} disabled={saving}>
                  Next <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </section>
          )}

          {cur === "spotify" && (
            <SpotifyStep onBack={back} onNext={next} canGoBack={step > 0} />
          )}

          {cur === "done" && (
            <section className="space-y-6 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-primary/20 text-primary">
                <Check className="h-7 w-7" />
              </div>
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                  You’re all set
                </h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  Your library is ready. You can change folders any time in
                  Settings. If anything looks off, please report it. That’s
                  exactly what this test is for.
                </p>
              </div>
              <Button onClick={finish}>
                Open my library <ArrowRight className="h-4 w-4" />
              </Button>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** Signing in with the account the developer sent: once, then kept. */
function AccountStep({
  onBack,
  onNext,
  canGoBack,
}: {
  onBack: () => void;
  onNext: () => void;
  canGoBack: boolean;
}) {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  useEffect(() => {
    void accountApi.status().then(setStatus);
  }, []);
  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Use the username and password you were sent with the app. You only do
          this once on this computer. It lets you find sets on YouTube from the
          app, and send problem reports.
        </p>
      </div>
      {status?.signed_in ? (
        <p className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          <Check className="h-4 w-4" /> Signed in as {status.username}
        </p>
      ) : (
        status && (
          <SignInForm
            initialUsername={status.username ?? ""}
            onSignedIn={setStatus}
          />
        )
      )}
      <div className="flex justify-between">
        <Button
          variant="ghost"
          className="-ml-4"
          onClick={onBack}
          disabled={!canGoBack}
        >
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <Button onClick={onNext} disabled={!status?.signed_in}>
          Next <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </section>
  );
}
