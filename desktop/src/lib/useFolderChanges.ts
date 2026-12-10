import { useEffect, useRef } from "react";
import { api } from "@/lib/api";

const EVERY_MS = 3000;

/**
 * Calls `onChange` when files are added to, removed from or renamed in the
 * library or staging folder (subfolders too). Polls a cheap fingerprint from
 * the sidecar every few seconds while the window is visible, and right away
 * when the window regains focus; the first check only sets the baseline.
 */
export function useFolderChanges(
  folder: "library" | "staging",
  onChange: () => void,
) {
  const last = useRef<string | null | undefined>(undefined);
  const callback = useRef(onChange);
  callback.current = onChange;

  useEffect(() => {
    let stopped = false;
    let busy = false;

    async function check() {
      if (busy || stopped || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const now = (await api.folderChanges())[folder];
        if (!stopped && last.current !== undefined && now !== last.current) {
          callback.current();
        }
        last.current = now;
      } catch {
        // The sidecar restarting or busy: try again next tick.
      } finally {
        busy = false;
      }
    }

    void check();
    const timer = window.setInterval(() => void check(), EVERY_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [folder]);
}
