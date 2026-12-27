// The tester's account with the app's service (dj_agent/account.py), and
// problem reports sent through it.
import { API_BASE, AUTH, getJSON } from "@/lib/http";

export interface AccountStatus {
  username: string | null;
  signed_in: boolean;
  /** Was signed in, and the service stopped accepting it (password reset). */
  expired: boolean;
}

async function call<T>(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...AUTH },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail ?? `failed (${res.status})`);
  return data as T;
}

export const accountApi = {
  status: () => getJSON<AccountStatus>("/api/account"),
  signIn: (username: string, password: string) =>
    call<AccountStatus>("POST", "/api/account/sign-in", { username, password }),
  signOut: () => call<AccountStatus>("DELETE", "/api/account"),
  /** Whether the app still has a Spotify sign-in saved from before it dropped
   *  Spotify, and forgetting it. */
  spotifyLeftover: () =>
    getJSON<{ connected: boolean }>("/api/spotify/leftover"),
  forgetSpotify: () =>
    call<{ connected: boolean }>("POST", "/api/spotify/forget"),
  /** `logs`: attach the ends of the app's and Soulseek's logs. */
  report: (problem: string, note: string, logs: boolean) =>
    call<{ id: number | null }>("POST", "/api/report", { problem, note, logs }),
};
