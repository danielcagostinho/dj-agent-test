// A newer release of the app (checked at launch and every 15 minutes) and, on
// Windows, one already downloaded and ready to install. The sidebar and the
// sign-in form show it.
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { usePolling } from "@/lib/usePolling";

export const LATEST_RELEASE =
  "https://github.com/danielcagostinho/dj-agent-releases/releases/latest";

export function useAppUpdate() {
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(
    null,
  );
  usePolling(
    async () => {
      const u = await api.update(__APP_VERSION__);
      setUpdate(
        u.available && u.version && u.url
          ? { version: u.version, url: u.url }
          : null,
      );
    },
    15 * 60 * 1000,
    { immediate: true },
  );

  const [ready, setReady] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    const bridge = window.djAgent;
    void bridge?.updateReady?.().then((v) => v && setReady(v));
    return bridge?.onUpdateReady?.(setReady);
  }, []);

  const install = () => {
    setInstalling(true);
    void window.djAgent?.installUpdate?.();
  };
  return { update, ready, installing, install };
}
