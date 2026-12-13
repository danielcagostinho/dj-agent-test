// Tester problem reports to the developer.
//
// Sent from the window straight to Web3Forms (its free tier only accepts browser
// submissions), after the sidecar grants a slot: at most one report every couple
// of minutes and a few a day, across restarts. If sending isn't possible, the UI
// falls back to a pre-filled email.
//
// Both settings come from the build environment (desktop/.env.production, which
// the developer maintains), not from source:
//   VITE_FEEDBACK_EMAIL    where reports go (also the email fallback)
//   VITE_WEB3FORMS_KEY     the Web3Forms access key (public by design: it only
//                          lets people send *to* the developer)

const FEEDBACK_EMAIL =
  (import.meta.env.VITE_FEEDBACK_EMAIL as string | undefined) ?? "";
const WEB3FORMS_KEY =
  (import.meta.env.VITE_WEB3FORMS_KEY as string | undefined) ?? "";
const WEB3FORMS_URL = "https://api.web3forms.com/submit";

const API_BASE = window.djAgent?.apiBase ?? "http://127.0.0.1:8766";
const API_TOKEN = window.djAgent?.apiToken ?? "";

export interface Report {
  /** Short machine-readable reason, e.g. "not_allowed" or "sign_in_failed: access_denied". */
  problem: string;
  /** The tester's Spotify account email, so they can be added to the allowlist. */
  contact: string;
  note: string;
}

export type SendResult =
  | { ok: true }
  | { ok: false; reason: "throttled"; retryAfter: number }
  | { ok: false; reason: "unavailable" };

/** Whether any way of reporting is set up in this build. */
export const canReport = !!(WEB3FORMS_KEY || FEEDBACK_EMAIL);

function body(r: Report): string {
  return [
    `Problem: ${r.problem}`,
    `Spotify account email: ${r.contact || "(not given)"}`,
    r.note ? `\nNote:\n${r.note}` : "",
    "",
    `App: dj-agent-test v${__APP_VERSION__}`,
    `System: ${navigator.userAgent}`,
    `Time: ${new Date().toISOString()}`,
  ].join("\n");
}

const SUBJECT = "dj-agent-test: Spotify won’t connect";

/** A pre-filled email: the fallback when sending isn't possible. Null if no
    address is configured. */
export function emailReport(r: Report): string | null {
  if (!FEEDBACK_EMAIL) return null;
  const q = new URLSearchParams({ subject: SUBJECT, body: body(r) });
  return `mailto:${FEEDBACK_EMAIL}?${q.toString().replace(/\+/g, "%20")}`;
}

export async function sendReport(r: Report): Promise<SendResult> {
  if (!WEB3FORMS_KEY) return { ok: false, reason: "unavailable" };
  try {
    const slot = await fetch(`${API_BASE}/api/feedback/reserve`, {
      method: "POST",
      headers: { "X-DJ-Agent-Token": API_TOKEN },
    });
    if (slot.status === 429) {
      const j = await slot.json().catch(() => ({}));
      return {
        ok: false,
        reason: "throttled",
        retryAfter: Number(j.retry_after) || 120,
      };
    }
    if (!slot.ok) return { ok: false, reason: "unavailable" };

    const res = await fetch(WEB3FORMS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        access_key: WEB3FORMS_KEY,
        subject: SUBJECT,
        from_name: "dj-agent-test",
        ...(r.contact.includes("@") ? { replyto: r.contact } : {}),
        message: body(r),
      }),
    });
    const j = await res.json().catch(() => ({}));
    return res.ok && j.success
      ? { ok: true }
      : { ok: false, reason: "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
