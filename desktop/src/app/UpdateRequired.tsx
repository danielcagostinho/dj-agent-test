import { useEffect, useState } from "react";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";

const RELEASES =
  "https://github.com/danielcagostinho/dj-agent-releases/releases/latest";
const IS_WIN = navigator.userAgent.includes("Windows");

/** The version this app must update to, when the proxy no longer answers this
 *  one (null when it's fine). Asked of the Electron side, which checks on launch
 *  and every 15 minutes. */
export function useUpdateRequired(): string | null {
  const [required, setRequired] = useState<string | null>(null);
  useEffect(() => {
    const bridge = window.djAgent;
    void bridge?.updateRequired?.().then(setRequired);
    return bridge?.onUpdateRequired?.(setRequired);
  }, []);
  return required;
}

/** Shown instead of the whole app when this version is too old. Windows
 *  downloads the update in the background and installs it from here; macOS
 *  can't replace an unsigned app, so there it links to the download. */
export function UpdateRequired({ version }: { version: string }) {
  const [ready, setReady] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    const bridge = window.djAgent;
    void bridge?.updateReady?.().then((v) => v && setReady(v));
    return bridge?.onUpdateReady?.(setReady);
  }, []);

  return (
    <div className="flex h-full w-full items-center justify-center bg-background p-8">
      <div className="fixed inset-x-0 top-0 z-drag h-7 [-webkit-app-region:drag]" />
      <div className="flex max-w-sm flex-col gap-4">
        <div>
          <h1 className="text-lg font-semibold">Update required</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            You have v{__APP_VERSION__}, which is no longer supported. Update to
            v{version} or newer to keep using dj-agent-test. Your library, sets
            and settings stay as they are.
          </p>
        </div>
        {IS_WIN && ready ? (
          <Button
            disabled={installing}
            onClick={() => {
              setInstalling(true);
              void window.djAgent?.installUpdate?.();
            }}
          >
            <RefreshCw
              className={installing ? "h-4 w-4 animate-spin" : "h-4 w-4"}
            />
            {installing ? "Updating…" : `Restart to update to v${ready}`}
          </Button>
        ) : IS_WIN ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Downloading the update…
          </p>
        ) : null}
        <a
          href={RELEASES}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({
            variant: IS_WIN ? "outline" : "default",
          })}
        >
          <Download className="h-4 w-4" />
          {IS_WIN ? "Download it yourself" : "Download the update"}
        </a>
      </div>
    </div>
  );
}
