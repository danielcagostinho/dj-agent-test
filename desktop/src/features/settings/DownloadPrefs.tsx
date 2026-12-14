// What Find on Soulseek recommends and lists first: a file format, and
// Extended Mixes before other cuts. In onboarding and Settings.
import { Check } from "lucide-react";
import type { DownloadFormat } from "@/lib/api";
import { cn } from "@/lib/utils";

const FORMATS: { id: DownloadFormat; label: string; hint: string }[] = [
  {
    id: "lossless",
    label: "Any lossless",
    hint: "FLAC, WAV or AIFF, whichever is quickest",
  },
  {
    id: "flac",
    label: "FLAC",
    hint: "Lossless and smaller; keeps tags and art",
  },
  { id: "wav", label: "WAV", hint: "Lossless; plays on every CDJ" },
  { id: "aiff", label: "AIFF", hint: "Lossless with tags; Rekordbox-friendly" },
  { id: "mp3", label: "MP3 320", hint: "Smallest files; fine for most rigs" },
];

export function DownloadPrefsFields({
  format,
  extended,
  onChange,
}: {
  format: DownloadFormat;
  extended: boolean;
  onChange: (p: { format?: DownloadFormat; extended?: boolean }) => void;
}) {
  return (
    <div className="space-y-4">
      <div
        role="radiogroup"
        aria-label="Preferred format"
        className="grid gap-2 sm:grid-cols-2"
      >
        {FORMATS.map((f) => {
          const on = f.id === format;
          return (
            <button
              key={f.id}
              role="radio"
              aria-checked={on}
              onClick={() => onChange({ format: f.id })}
              className={cn(
                "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                on
                  ? "border-primary/60 bg-primary/10"
                  : "border-border hover:border-border/80 hover:bg-accent/40",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                  on
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-muted-foreground/50",
                )}
              >
                {on && <Check className="h-3 w-3" />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{f.label}</span>
                <span className="block text-xs text-muted-foreground">
                  {f.hint}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-accent/40">
        <input
          type="checkbox"
          checked={extended}
          onChange={(e) => onChange({ extended: e.target.checked })}
          className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
        />
        <span>
          <span className="block text-sm font-medium">
            Prefer Extended Mixes
          </span>
          <span className="block text-xs text-muted-foreground">
            When a track has an Extended Mix, recommend that first: longer
            intros and outros to mix with.
          </span>
        </span>
      </label>
    </div>
  );
}
