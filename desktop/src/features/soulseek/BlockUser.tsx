// Blocking a Soulseek user whose downloads never come: their files are left
// out of every search, "Download set" and the daily check from then on
// (unblock in Settings → Experimental → Soulseek).
import { Ban, Loader2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { soulseekApi } from "@/features/soulseek/api";

export function BlockUserButton({
  username,
  onBlocked,
}: {
  username: string;
  onBlocked?: () => void;
}) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">(
    "idle",
  );
  async function block() {
    setState("busy");
    try {
      await soulseekApi.block(username, true);
      setState("done");
      onBlocked?.();
    } catch {
      setState("failed");
    }
  }
  if (state === "done")
    return (
      <span
        className="shrink-0 text-xs text-muted-foreground"
        title="Their files won't be offered again. Unblock in Settings → Experimental → Soulseek."
      >
        Blocked
      </span>
    );
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 shrink-0 px-2 text-xs"
      disabled={state === "busy"}
      onClick={() => void block()}
      title={`Never offer files from ${username} again (unblock in Settings)`}
    >
      {state === "busy" ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Ban className="h-3 w-3" />
      )}
      {state === "failed" ? "Try again" : "Block user"}
    </Button>
  );
}
