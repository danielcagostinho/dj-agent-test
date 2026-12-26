// Signing in with the account the developer sent (once: the app keeps it).
import { Loader2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type AccountStatus, accountApi } from "@/features/account/api";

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
      <div className="flex max-w-sm flex-col gap-2">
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
    </form>
  );
}
