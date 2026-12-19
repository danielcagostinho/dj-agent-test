import { useEffect, useState } from "react";
import { api } from "@/lib/api";

// Feature flags (Settings → Experimental), shared by every view: turning one
// on in Settings shows its buttons elsewhere straight away.
const CHANGED = "dj-features-changed";
let known: Record<string, boolean> | null = null;
const EMPTY: Record<string, boolean> = {};

export function useFeatures() {
  const [features, setFeatures] = useState<Record<string, boolean>>(
    known ?? EMPTY,
  );
  useEffect(() => {
    const load = () =>
      api
        .settings()
        .then((s) => {
          known = s.features ?? {};
          setFeatures(known);
        })
        .catch(() => {});
    if (!known) void load();
    const onChange = () => setFeatures(known ?? EMPTY);
    window.addEventListener(CHANGED, onChange);
    return () => window.removeEventListener(CHANGED, onChange);
  }, []);

  async function set(name: string, on: boolean) {
    const s = await api.setFeature(name, on);
    known = s.features ?? {};
    window.dispatchEvent(new Event(CHANGED));
  }
  /** False until the flags have been read (until then every flag reads off). */
  const loaded = features !== EMPTY;
  return { features, loaded, set };
}
