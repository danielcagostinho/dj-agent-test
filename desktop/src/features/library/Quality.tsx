import { useEscape } from "@/lib/useEscape";
import { Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type QualityReport, type Spectrogram, qualityApi } from "@/features/library/api";
import { cn } from "@/lib/utils";

/** What a report says, in a few words, and how worried to be. */
function qualityLabel(r: QualityReport): {
  text: string;
  tone: "good" | "ok" | "warn" | "bad" | "none";
} {
  if (r.verdict === "unreadable") return { text: "Can't read", tone: "none" };
  if (r.lossless_container)
    return r.suspect
      ? { text: "Fake lossless", tone: "bad" }
      : { text: "Lossless", tone: "good" };
  if (r.estimated === "~320") return { text: "~320", tone: "good" };
  if (r.estimated === "~256") return { text: "~256", tone: "ok" };
  if (r.estimated === "~192") return { text: "~192", tone: "warn" };
  return { text: "~128", tone: "bad" };
}

const TONES = {
  good: "bg-emerald-500/15 text-emerald-300",
  ok: "bg-sky-500/10 text-sky-200",
  warn: "bg-amber-500/15 text-amber-300",
  bad: "bg-red-500/15 text-red-300",
  none: "bg-muted text-muted-foreground",
} as const;

export function QualityBadge({
  report,
  onClick,
}: {
  report: QualityReport;
  onClick?: () => void;
}) {
  const { text, tone } = qualityLabel(report);
  return (
    <button
      onClick={onClick}
      title={`Cutoff ${report.cutoff_khz} kHz · ${report.estimated || "unknown"}. Click for the spectrogram.`}
      className={cn(
        "rounded px-1.5 py-0.5 text-[10px] font-medium",
        TONES[tone],
        onClick && "hover:brightness-125",
      )}
    >
      {text}
    </button>
  );
}

// A magma-like colour ramp (dark → purple → orange → pale yellow), as the full
// app's spectrogram uses.
const STOPS: [number, number, number][] = [
  [0, 0, 4],
  [59, 15, 112],
  [140, 41, 129],
  [222, 73, 104],
  [254, 159, 109],
  [252, 253, 191],
];
function colour(v: number): [number, number, number] {
  const x = (v / 255) * (STOPS.length - 1);
  const i = Math.min(Math.floor(x), STOPS.length - 2);
  const t = x - i;
  const [a, b] = [STOPS[i], STOPS[i + 1]];
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function SpectrogramCanvas({ spec }: { spec: Spectrogram }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const raw = Uint8Array.from(atob(spec.data), (ch) => ch.charCodeAt(0));
    const img = ctx.createImageData(spec.width, spec.height);
    for (let i = 0; i < raw.length; i++) {
      const [r, g, b] = colour(raw[i]);
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
    c.width = spec.width;
    c.height = spec.height;
    ctx.putImageData(img, 0, 0);
  }, [spec]);

  const maxKhz = spec.max_hz / 1000;
  const cutoffTop = Math.max(0, 1 - spec.report.cutoff_khz / maxKhz) * 100;
  const ticks = [0, 5, 10, 15, 20].filter((k) => k <= maxKhz);
  return (
    <div className="flex gap-2">
      <div className="relative w-8 shrink-0 text-right text-[10px] text-muted-foreground">
        {ticks.map((k) => (
          <span
            key={k}
            className="absolute right-0 -translate-y-1/2"
            style={{ top: `${(1 - k / maxKhz) * 100}%` }}
          >
            {k}k
          </span>
        ))}
      </div>
      <div className="relative min-w-0 flex-1">
        <canvas
          ref={canvas}
          className="block h-64 w-full rounded [image-rendering:pixelated]"
        />
        <div
          className="pointer-events-none absolute inset-x-0 border-t border-dashed border-cyan-300"
          style={{ top: `${cutoffTop}%` }}
        >
          <span className="absolute right-1 top-0.5 rounded bg-black/60 px-1 text-[10px] text-cyan-200">
            cutoff {spec.report.cutoff_khz} kHz
          </span>
        </div>
      </div>
    </div>
  );
}

function explain(r: QualityReport): string {
  if (r.verdict === "unreadable")
    return "This file couldn't be decoded, so its quality can't be judged.";
  if (r.lossless_container && r.suspect)
    return `This is a ${r.format} (a lossless format), but its sound stops at ${r.cutoff_khz} kHz, like an MP3's. It was most likely made from a lossy file, so it's no better than one.`;
  if (r.lossless_container)
    return "Sound reaches the top of the spectrum: genuinely lossless.";
  if (r.estimated === "~320")
    return "Sound reaches about 20 kHz: a clean high-quality file (around 320 kbps).";
  if (!r.suspect)
    return `Sound stops at ${r.cutoff_khz} kHz: good, though not the top quality (around 256 kbps).`;
  return `Sound stops at ${r.cutoff_khz} kHz: a low-quality encode (${r.estimated} kbps). Worth finding a better copy if you'll play it out.`;
}

/** The spectrogram and verdict for one file. */
export function QualityDialog({
  path,
  name,
  onClose,
  onChecked,
}: {
  path: string;
  name: string;
  onClose: () => void;
  onChecked?: (r: QualityReport) => void;
}) {
  useEscape(onClose);
  const [data, setData] = useState<{
    report: QualityReport;
    spectrogram: Spectrogram | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    qualityApi
      .one(path)
      .then((d) => {
        setData(d);
        onChecked?.(d.report);
      })
      .catch((e) => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6 motion-safe:animate-appear"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-3xl rounded-xl border border-border bg-background p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">Quality</h2>
            <p className="truncate text-sm text-muted-foreground" title={path}>
              {name}
            </p>
          </div>
          <button
            onClick={onClose}
            title="Close"
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {error && <p className="text-sm text-red-300">{error}</p>}
        {!data && !error && (
          <p className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Analysing the spectrum…
          </p>
        )}
        {data && (
          <>
            {data.spectrogram && <SpectrogramCanvas spec={data.spectrogram} />}
            <div className="mt-4 flex items-start gap-3">
              <QualityBadge report={data.report} />
              <p className="text-sm text-muted-foreground">
                {explain(data.report)}
                {data.report.note && ` (${data.report.note})`}
              </p>
            </div>
            <p className="mt-3 text-xs text-muted-foreground/70">
              Read from the frequency cutoff: lossy encoders cut the highs (128
              kbps around 16 kHz, 320 around 20 kHz), lossless goes to ~22 kHz.
              A very dark master can look lower than it is.
            </p>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Saved quality results for the library/staging, and the background scan. */
export function useQuality() {
  const [reports, setReports] = useState<Record<string, QualityReport>>({});
  const [progress, setProgress] = useState<{
    running: boolean;
    done: number;
    total: number;
  }>({ running: false, done: 0, total: 0 });

  const refresh = useCallback(async () => {
    try {
      const r = await qualityApi.results();
      setReports(r.reports);
      setProgress({ running: r.running, done: r.done, total: r.total });
      return r.running;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // While a scan runs, follow it.
  useEffect(() => {
    if (!progress.running) return;
    const t = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(t);
  }, [progress.running, refresh]);

  return {
    reports,
    progress,
    scan: async () => {
      await qualityApi.scan();
      await refresh();
    },
    stop: async () => {
      await qualityApi.stop();
      await refresh();
    },
    remember: (path: string, r: QualityReport) =>
      setReports((cur) => ({ ...cur, [path]: r })),
  };
}
