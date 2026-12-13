import { useCallback, useEffect, useRef, useState } from "react";
import { type SpotifyStatus, spotify } from "@/features/spotify/api";

// Signing in happens in the user's browser; the app polls until the sidecar has
// the tokens. Give up after a few minutes so an abandoned tab doesn't poll forever.
const POLL_MS = 1500;
const GIVE_UP_MS = 5 * 60 * 1000;

function explain(s: SpotifyStatus): string | null {
  if (s.problem === "not_allowed")
    return "Spotify didn’t let this account in. This test build only works for Spotify accounts the developer has added.";
  if (s.problem === "sign_in_failed")
    return s.detail === "access_denied"
      ? "The Spotify sign-in was cancelled."
      : "The Spotify sign-in didn’t complete.";
  return null;
}

/** Spotify connection state, plus connect (opens the browser) and disconnect. */
export function useSpotify() {
  const [status, setStatus] = useState<SpotifyStatus | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const stopPolling = () => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    setWaiting(false);
  };

  const refresh = useCallback(async () => {
    try {
      const s = await spotify.status();
      setStatus(s);
      const why = explain(s);
      if (why) setError(why);
      else if (s.connected) setError(null);
      return s;
    } catch (e) {
      setError(String(e));
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    return stopPolling;
  }, [refresh]);

  async function connect() {
    setError(null);
    try {
      const { auth_url } = await spotify.connect();
      // The window's open handler sends https links to the system browser.
      window.open(auth_url, "_blank");
      const started = Date.now();
      stopPolling();
      setWaiting(true);
      timer.current = window.setInterval(async () => {
        const s = await refresh();
        if (s?.connected || s?.problem) stopPolling();
        else if (Date.now() - started > GIVE_UP_MS) {
          stopPolling();
          setError("Didn’t hear back from Spotify. Try connecting again.");
        }
      }, POLL_MS);
    } catch (e) {
      setError(String(e));
    }
  }

  async function disconnect() {
    stopPolling();
    setStatus(await spotify.disconnect());
  }

  return {
    status,
    connected: !!status?.connected,
    /** Set when connecting failed in a way worth reporting to the developer. */
    problem: status?.problem
      ? [status.problem, status.detail].filter(Boolean).join(": ")
      : error
        ? `connect_error: ${error}`
        : null,
    user: status?.user ?? null,
    waiting,
    error,
    connect,
    cancel: stopPolling,
    disconnect,
    refresh,
  };
}
