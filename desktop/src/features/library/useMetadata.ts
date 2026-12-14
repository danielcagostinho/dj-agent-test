// Library metadata: the stored lookups, the background scan and the actions
// on them (the review UI is in Metadata.tsx).
import { useEffect, useMemo, useRef, useState } from "react";
import { type MetadataEntry, type MetadataStatus, type ScanState, metadata } from "@/features/library/api";
import { SpotifyApiError, spotifyLimitText } from "@/features/spotify/api";
import { usePolling } from "@/lib/usePolling";

export function errorText(e: unknown): string {
  if (e instanceof SpotifyApiError) {
    if (e.code === "not_connected")
      return "Connect Spotify first (Settings or the Spotify tab).";
    const limit = spotifyLimitText(e);
    if (limit) return limit;
    return e.message;
  }
  return String(e);
}

/** Library metadata: the stored lookups, the scan job, and actions on them. */
export function useMetadata() {
  const [entries, setEntries] = useState<Record<string, MetadataEntry> | null>(
    null,
  );
  const [scan, setScan] = useState<ScanState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Set when a scan started here finishes, to show what it found.
  const [finished, setFinished] = useState<ScanState | null>(null);
  const wasRunning = useRef(false);

  async function load() {
    try {
      const r = await metadata.all();
      setEntries(r.entries);
      setScan(r.scan);
      if (wasRunning.current && !r.scan.running) setFinished(r.scan);
      wasRunning.current = r.scan.running;
      return r.scan;
    } catch (e) {
      setErr(errorText(e));
      return null;
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // While a scan runs, follow it.
  usePolling(load, 1500, { active: !!scan?.running });

  async function start(mode: "missing" | "all") {
    setErr(null);
    setFinished(null);
    try {
      const s = await metadata.scan(mode);
      setScan(s);
      wasRunning.current = true;
    } catch (e) {
      setErr(errorText(e));
    }
  }

  async function stop() {
    setScan(await metadata.stop());
  }

  async function confirmExact() {
    setErr(null);
    try {
      await metadata.confirmExact();
      await load();
    } catch (e) {
      setErr(errorText(e));
    }
  }

  const update = (path: string, e: MetadataEntry) =>
    setEntries((cur) => ({ ...(cur ?? {}), [path]: e }));

  const counts = useMemo(() => {
    const c: Record<MetadataStatus, number> = {
      suggested: 0,
      not_found: 0,
      confirmed: 0,
      rejected: 0,
    };
    for (const e of Object.values(entries ?? {})) c[e.status] += 1;
    return c;
  }, [entries]);

  return {
    entries,
    scan,
    err,
    counts,
    finished,
    dismissFinished: () => setFinished(null),
    confirmExact,
    start,
    stop,
    update,
  };
}

export type Metadata = ReturnType<typeof useMetadata>;
