import { useEffect, useState } from "react";
import { api } from "@/lib/api";

// Feature flags (Settings → Experimental), shared by every view: turning one
// on in Settings shows its buttons elsewhere straight away.
const CHANGED = "dj-features-changed";
let known: Record<string, boolean> | null = null;

export function useFeatures() {
  const [features, setFeatures] = useState<Record<string, boolean>>(
    known ?? {},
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
    const onChange = () => setFeatures(known ?? {});
    window.addEventListener(CHANGED, onChange);
    return () => window.removeEventListener(CHANGED, onChange);
  }, []);

  async function set(name: string, on: boolean) {
    const s = await api.setFeature(name, on);
    known = s.features ?? {};
    window.dispatchEvent(new Event(CHANGED));
  }
  return { features, set };
}
