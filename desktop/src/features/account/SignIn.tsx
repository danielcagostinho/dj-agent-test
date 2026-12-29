// Signing in with the account the developer sent (once: the app keeps it).
import { Download, Loader2, RefreshCw } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type AccountStatus, accountApi } from "@/features/account/api";
import { LATEST_RELEASE, useAppUpdate } from "@/app/useAppUpdate";
import { cn } from "@/lib/utils";

export function SignInForm({
  initialUsername = "",
  onSignedIn,
}: {
  initialUsername?: string;
  onSignedIn: (s: AccountStatus) => void;
}) {
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      onSignedIn(await accountApi.signIn(username.trim(), password));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-col gap-2">
        <Input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="Username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
        />
        <Input
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          type="password"
          placeholder="Password"
          autoComplete="current-password"
        />
        <Button type="submit" disabled={busy || !username.trim() || !password}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Sign in
        </Button>
      </div>
      {err && <p className="text-xs text-red-300">{err}</p>}
      <SignInUpdate failed={!!err} />
    </form>
  );
}

/** A newer app, offered right on the sign-in (an old version may be why it
 *  fails). After a failed sign-in with no update found, still a link to the
 *  latest release: the update check itself may not get through. */
function SignInUpdate({ failed }: { failed: boolean }) {
  const { update, ready, installing, install } = useAppUpdate();
  const box =
    "flex w-full items-center gap-2 rounded-md bg-sky-500/15 px-3 py-2 text-left text-xs text-sky-300 hover:bg-sky-500/25 disabled:opacity-60";
  if (ready)
    return (
      <button
        type="button"
        disabled={installing}
        onClick={install}
        className={box}
      >
        <RefreshCw
          className={cn("h-3.5 w-3.5 shrink-0", installing && "animate-spin")}
        />
        {installing
          ? "Updating…"
          : `Update the app: restart to install v${ready} (you have v${__APP_VERSION__})`}
      </button>
    );
  if (update)
    return (
      <a href={update.url} target="_blank" rel="noreferrer" className={box}>
        <Download className="h-3.5 w-3.5 shrink-0" />
        Update the app: download v{update.version} (you have v{__APP_VERSION__})
      </a>
    );
  if (failed)
    return (
      <a
        href={LATEST_RELEASE}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        Still stuck? Download the latest version (you have v{__APP_VERSION__})
      </a>
    );
  return null;
}
