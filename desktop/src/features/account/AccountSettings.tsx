// Settings → Account: the tester's sign-in, "Report a problem" (with the
// app's logs if they agree), sent to the developer under their name, and, for
// anyone who connected Spotify before the app dropped it, a way to disconnect.
import { Check, ExternalLink, Loader2, Send } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type AccountStatus, accountApi } from "@/features/account/api";
import { SignInForm } from "@/features/account/SignIn";

export function AccountSettings() {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  useEffect(() => {
    void accountApi.status().then(setStatus);
  }, []);
  if (!status) return null;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="text-sm font-medium text-foreground">Your account</div>
        {status.signed_in ? (
          <div className="mt-2 flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              Signed in as{" "}
              <span className="text-foreground">{status.username}</span>. You
              stay signed in on this computer.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void accountApi.signOut().then(setStatus)}
            >
              Sign out
            </Button>
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            <p className="text-sm text-muted-foreground">
              {status.expired
                ? "Your sign-in stopped working (your password may have been reset). Sign in again."
                : "Sign in with the username and password you were sent. You only do this once on this computer."}
            </p>
            <SignInForm
              initialUsername={status.username ?? ""}
              onSignedIn={setStatus}
            />
          </div>
        )}
      </div>
      {status.signed_in && <ReportForm />}
      <SpotifyLeftover />
    </div>
  );
}

const SPOTIFY_APPS = "https://www.spotify.com/account/apps/";

/** Shown only if a Spotify sign-in from an earlier version is still saved. */
function SpotifyLeftover() {
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void accountApi
      .spotifyLeftover()
      .then((r) => setConnected(r.connected))
      .catch(() => {});
  }, []);
  if (!connected) return null;
  async function disconnect() {
    setBusy(true);
    try {
      setConnected((await accountApi.forgetSpotify()).connected);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="text-sm font-medium text-foreground">Spotify</div>
      <p className="mt-1 text-sm text-muted-foreground">
        Spotify is no longer part of the app. You connected it before:
        Disconnect removes the app’s saved Spotify sign-in from this computer.
        To also remove the app’s access from your Spotify account, open
        Spotify’s Manage apps page.
      </p>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void disconnect()}
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Disconnect Spotify
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => window.open(SPOTIFY_APPS, "_blank")}
        >
          <ExternalLink className="h-3.5 w-3.5" /> Open Spotify’s Manage apps
        </Button>
      </div>
    </div>
  );
}

function ReportForm() {
  const [note, setNote] = useState("");
  const [logs, setLogs] = useState(true);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setState("sending");
    setErr(null);
    try {
      await accountApi.report("general", note.trim(), logs);
      setState("sent");
      setNote("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setState("idle");
    }
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <div>
        <div className="text-sm font-medium text-foreground">
          Report a problem
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Tell the developer what happened. It’s sent with your username and app
          version.
        </p>
      </div>
      <textarea
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
          if (state === "sent") setState("idle");
        }}
        rows={4}
        placeholder="What were you doing, and what went wrong?"
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={logs}
          onChange={(e) => setLogs(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
        />
        <span className="text-xs text-muted-foreground">
          Include the app’s logs (what the app and Soulseek recorded recently,
          including file and folder names; never passwords). They help most.
        </span>
      </label>
      <div className="flex items-center justify-end gap-3">
        {state === "sent" && (
          <span className="flex items-center gap-1.5 text-xs text-emerald-300">
            <Check className="h-3.5 w-3.5" /> Sent. Thank you!
          </span>
        )}
        {err && <span className="text-xs text-red-300">{err}</span>}
        <Button
          type="submit"
          size="sm"
          disabled={state === "sending" || (!note.trim() && !logs)}
        >
          {state === "sending" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
          Send
        </Button>
      </div>
    </form>
  );
}
