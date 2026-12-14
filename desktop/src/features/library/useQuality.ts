import { useCallback, useEffect, useState } from "react";
import { type QualityReport, qualityApi } from "@/features/library/api";
import { usePolling } from "@/lib/usePolling";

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
  usePolling(refresh, 1500, { active: progress.running });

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
