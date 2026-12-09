import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Disc3,
  FolderOpen,
  Inbox,
  Library,
  ShieldCheck,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const STEPS = ["Welcome", "Library", "Staging", "Done"] as const;

// Must match the fade-out duration in tailwind.config.js.
const FADE_OUT_MS = 150;
const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function Stepper({ step }: { step: number }) {
  return (
    <div className="mb-10 flex items-center">
      {STEPS.map((label, i) => (
        <div key={label} className="flex flex-1 items-center last:flex-none">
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
              {label}
            </span>
          </div>
          {i < STEPS.length - 1 && (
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

/** First-run flow: welcome, pick the library and (optionally) staging folders, done. */
export function OnboardingView({ onFinish }: { onFinish: () => void }) {
  const [step, setStepNow] = useState(0);
  // True while the current step fades out, before the next one fades in.
  const [leaving, setLeaving] = useState(false);
  const [closing, setClosing] = useState(false);
  const [library, setLibrary] = useState<string | null>(null);
  const [staging, setStaging] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Fade the current step out, then swap in the next (which fades itself in).
  function setStep(next: number) {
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

  async function choose(set: (p: string) => void) {
    const p = await api.pickFolder();
    if (p) set(p);
  }

  // Saves both folders when leaving the staging step (with or without one).
  async function saveAndFinish(withStaging: boolean) {
    setErr(null);
    setSaving(true);
    try {
      await api.saveFolders({
        library_path: library ?? undefined,
        staging_path: withStaging ? (staging ?? undefined) : undefined,
      });
      if (!withStaging) setStaging(null);
      setStep(3);
    } catch (e) {
      setErr(`Couldn’t save. Check the folders still exist. (${e})`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className={cn(
        "flex h-full w-full items-center justify-center overflow-auto bg-background px-8 py-12",
        "motion-safe:animate-fade-in",
        closing && "motion-safe:animate-fade-out",
      )}
    >
      <div className="w-full max-w-xl">
        <Stepper step={step} />
        <div
          key={step}
          className={cn(
            "motion-safe:animate-fade-in",
            leaving && "pointer-events-none motion-safe:animate-fade-out",
          )}
        >
          {step === 0 && (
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
                <Button onClick={() => setStep(1)}>
                  Get started <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </section>
          )}

          {step === 1 && (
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
                <Button variant="ghost" onClick={() => setStep(0)}>
                  <ArrowLeft className="h-4 w-4" /> Back
                </Button>
                <Button onClick={() => setStep(2)} disabled={!library}>
                  Next <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </section>
          )}

          {step === 2 && (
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
                  onClick={() => setStep(1)}
                  disabled={saving}
                >
                  <ArrowLeft className="h-4 w-4" /> Back
                </Button>
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    onClick={() => void saveAndFinish(false)}
                    disabled={saving}
                  >
                    Skip
                  </Button>
                  <Button
                    onClick={() => void saveAndFinish(true)}
                    disabled={!staging || saving}
                  >
                    Next <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </section>
          )}

          {step === 3 && (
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
