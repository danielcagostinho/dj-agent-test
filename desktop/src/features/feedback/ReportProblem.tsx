import { Check, Loader2, Send } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { canReport, emailReport, sendReport } from "@/features/feedback/feedback";

function minutes(seconds: number): string {
  if (seconds < 90) return "a couple of minutes";
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} minutes`;
  return `${Math.ceil(seconds / 3600)} hours`;
}

/** "Let the developer know": a short in-app form, with email as the fallback. */
export function ReportProblem({ problem }: { problem: string }) {
  const [open, setOpen] = useState(false);
  const [contact, setContact] = useState("");
  const [note, setNote] = useState("");
  const [state, setState] = useState<
    "idle" | "sending" | "sent" | "throttled" | "fallback"
  >("idle");
  const [wait, setWait] = useState(0);

  if (!canReport) return null;
  const report = { problem, contact: contact.trim(), note: note.trim() };
  const mailto = emailReport(report);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setState("sending");
    const r = await sendReport(report);
    if (r.ok) setState("sent");
    else if (r.reason === "throttled") {
      setWait(r.retryAfter);
      setState("throttled");
    } else setState("fallback");
  }

  if (state === "sent") {
    return (
      <p className="flex items-center gap-2 text-sm text-emerald-300">
        <Check className="h-4 w-4" /> Sent. Daniel will get back to you.
      </p>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-sm text-primary underline-offset-4 hover:underline"
      >
        Let the developer know
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="w-full max-w-md space-y-2 text-left">
      <p className="text-sm text-muted-foreground">
        This test build only works for Spotify accounts the developer has added.
        Send your Spotify account’s email and you’ll be added.
      </p>
      <Input
        type="email"
        value={contact}
        onChange={(e) => setContact(e.target.value)}
        placeholder="Your Spotify account email"
        required
      />
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Anything else? (optional)"
        rows={2}
        maxLength={1000}
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {state === "throttled" && (
        <p className="text-sm text-amber-300">
          You’ve sent a report recently. You can send another in {minutes(wait)}
          .
        </p>
      )}
      {state === "fallback" && (
        <p className="text-sm text-amber-300">
          Couldn’t send from the app.
          {mailto && (
            <>
              {" "}
              <a
                href={mailto}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                Send it by email instead
              </a>
              .
            </>
          )}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={state === "sending" || state === "throttled"}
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
