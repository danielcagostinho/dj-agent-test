import { Loader2, RotateCw, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type SoulseekStatus, soulseekApi } from "@/features/soulseek/api";
import { DownloadPrefsFields } from "@/features/settings/DownloadPrefs";
import type { DownloadFormat } from "@/lib/api";
import { type WishItem } from "@/features/wishlist/api";
import { api } from "@/lib/api";
import { useFeatures } from "@/lib/useFeatures";
import { usePolling } from "@/lib/usePolling";
import { tagClass } from "@/components/ui/tag";
import { nativeViewRect } from "@/lib/nativeView";

/** Settings → Experimental: the Soulseek flag, and the Soulseek account the
 *  app's own slskd signs in with. */
export function ExperimentalSettings() {
  const { features, set } = useFeatures();
  const on = !!features.soulseek;
  const [status, setStatus] = useState<SoulseekStatus | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // While slskd is starting or connecting, check again every few seconds.
  useEffect(() => {
    if (!on) setStatus(null);
  }, [on]);
  usePolling(async () => setStatus(await soulseekApi.status()), 3000, {
    active: on,
    immediate: true,
  });

  async function signIn(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      setStatus(await soulseekApi.signIn(name.trim(), password));
      setPassword("");
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      setStatus(await soulseekApi.signOut());
    } finally {
      setBusy(false);
    }
  }

  const state = !status
    ? null
    : status.error
      ? status.error
      : !status.signed_in_as
        ? "Not signed in."
        : status.connected
          ? `Signed in to Soulseek as ${status.signed_in_as}.`
          : status.running
            ? `Connecting as ${status.signed_in_as}…`
            : `Starting Soulseek…`;

  return (
    <div className="mt-8 space-y-2">
      <label className="block text-xs text-muted-foreground">
        Experimental
      </label>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-4">
        <input
          type="checkbox"
          checked={!!features.search}
          onChange={(e) => void set("search", e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
        />
        <span>
          <span className="block text-sm font-medium text-foreground">
            Search
          </span>
          <span className="mt-1 block text-sm text-muted-foreground">
            A Search page in the sidebar for finding tracks (from Deezer) and
            adding them to your wishlist. Spotify playlists include it.
          </span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-4">
        <input
          type="checkbox"
          checked={!!features.spotify}
          onChange={(e) => void set("spotify", e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
        />
        <span>
          <span className="block text-sm font-medium text-foreground">
            Spotify playlists
          </span>
          <span className="mt-1 block text-sm text-muted-foreground">
            Sign in to Spotify to see and edit your playlists, and make one from
            a set. Off for now: Spotify only lets this app serve a few users.
          </span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-4">
        <input
          type="checkbox"
          checked={!!features.stores}
          onChange={(e) => void set("stores", e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
        />
        <span>
          <span className="block text-sm font-medium text-foreground">
            Buy on Beatport and iTunes
          </span>
          <span className="mt-1 block text-sm text-muted-foreground">
            A Buy button on wishlist and set tracks. Beatport opens its search
            in your browser; iTunes looks the track up with Apple and opens it
            in the Music app.
          </span>
        </span>
      </label>
      <div className="rounded-lg border border-border bg-card p-4">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => void set("soulseek", e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
          />
          <span>
            <span className="block text-sm font-medium text-foreground">
              Soulseek
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">
              Search Soulseek for wishlist tracks and download them into
              Staging, inside the app. The app runs Soulseek (slskd) for you.
              What you download is your responsibility.
            </span>
          </span>
        </label>
        {on && (
          <div className="mt-4 space-y-2 pl-7">
            {status?.signed_in_as ? (
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">{state}</p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void signOut()}
                >
                  Sign out
                </Button>
              </div>
            ) : (
              <form onSubmit={signIn} className="space-y-2">
                <div className="flex gap-2">
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Soulseek username"
                    autoComplete="off"
                  />
                  <Input
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    type="password"
                    placeholder="Password"
                    autoComplete="off"
                  />
                  <Button
                    type="submit"
                    disabled={busy || !name.trim() || !password}
                  >
                    {busy && <Loader2 className="h-4 w-4 animate-spin" />} Sign
                    in
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  New to Soulseek? Pick any name and password: the account is
                  created the first time you sign in. Kept only on this
                  computer.
                </p>
                {state && (
                  <p className="text-xs text-muted-foreground">{state}</p>
                )}
              </form>
            )}
            {/* Shown before signing in too: without it, many downloads fail. */}
            {status && <Sharing status={status} onChange={setStatus} />}
            {status && (
              <DownloadsFolder
                folder={status.downloads}
                keepFolders={status.keep_folders}
                onChange={async (folder, keepFolders) => {
                  setNote(null);
                  try {
                    setStatus(
                      await soulseekApi.setDownloads(folder, keepFolders),
                    );
                  } catch (err) {
                    setNote(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
            )}
            <DownloadPrefsSetting />
            {status && (
              <BlockedUsers
                blocked={status.blocked ?? []}
                onChange={(blocked) => setStatus({ ...status, blocked })}
              />
            )}
            {note && <p className="text-xs text-red-300">{note}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/** The Soulseek page: slskd's own web app, drawn by the main process over
 *  this space. `searchId`: a search just started for a wishlist track. */
export function SoulseekView({
  searchId,
  onOpenSettings,
}: {
  searchId: string | null;
  onOpenSettings: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const bridge = window.djAgent;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!bridge?.openSoulseek) {
      setError("Soulseek works in the desktop app only.");
      setLoading(false);
      return;
    }
    // Just after launch slskd is still starting: keep trying for a while
    // (showing "Opening Soulseek…") before saying it isn't answering.
    let stop = false;
    let tries = 0;
    const open = () => {
      setLoading(true);
      void bridge.openSoulseek!(searchId ? { searchId } : {}).then((r) => {
        if (stop) return;
        const starting =
          !!r.error &&
          /isn't (running|answering)/.test(r.error) &&
          !/Staging|include/.test(r.error);
        if (starting && ++tries < 15) {
          window.setTimeout(open, 2000);
          return;
        }
        setError(r.error ?? null);
        setLoading(false);
      });
    };
    setError(null);
    open();
    return () => {
      stop = true;
    };
  }, [bridge, searchId, attempt]);

  // Keep the page over the space; take it away when leaving.
  useEffect(() => {
    const el = area.current;
    if (!el || !bridge?.setSoulseekBounds || error) return;
    let raf = 0;
    let last = "";
    const tick = () => {
      // Short of the Downloads panel when it's open (see lib/nativeView.ts).
      const r = nativeViewRect(el);
      const key = `${r.x}|${r.y}|${r.width}|${r.height}`;
      if (key !== last) {
        last = key;
        bridge.setSoulseekBounds?.(r);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      bridge.setSoulseekBounds?.(null);
    };
  }, [bridge, error]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-border px-6 py-3">
        <div>
          <h1 className="text-lg font-semibold">Soulseek</h1>
          <p className="text-xs text-muted-foreground">
            Downloads go to your Staging folder, then show up on your wishlist.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setAttempt((n) => n + 1)}
        >
          <RotateCw className="h-4 w-4" /> Reload
        </Button>
      </div>
      {!error && <ShareBanner />}
      {error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="max-w-sm text-sm text-muted-foreground">
            {error.includes("isn't running") || error.includes("Staging")
              ? `${error}. Sign in to Soulseek in Settings → Experimental.`
              : error}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={onOpenSettings}>
              Open Settings
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </Button>
          </div>
        </div>
      ) : (
        <div ref={area} className="relative min-h-0 flex-1">
          {loading && (
            <p className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Opening Soulseek…
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Where Soulseek saves downloads: the Staging folder (so they show up as
 *  wishlist arrivals and in Staging), or a folder the user picks. */
function DownloadsFolder({
  folder,
  keepFolders,
  onChange: change,
}: {
  folder: string | null;
  keepFolders: boolean;
  onChange: (folder: string | null, keepFolders: boolean) => void;
}) {
  const onChange = (f: string | null) => change(f, keepFolders);
  const staging = folder === null;
  async function choose() {
    const picked = await window.djAgent?.pickFolder?.();
    if (picked) onChange(picked);
  }
  return (
    <div className="space-y-1.5 border-t border-border/60 pt-3">
      <div className="text-xs font-medium text-foreground">
        Downloads folder
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={staging}
          onChange={(e) => (e.target.checked ? onChange(null) : void choose())}
          className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
        />
        Same as my Staging folder (downloads show up in Staging and on your
        wishlist)
      </label>
      {!staging && (
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            title={folder ?? ""}
          >
            {folder}
          </span>
          <Button size="sm" variant="outline" onClick={() => void choose()}>
            Choose…
          </Button>
        </div>
      )}
      {!staging && (
        <p className="text-xs text-amber-300/80">
          Downloads saved here won’t show up in Staging or as wishlist arrivals.
        </p>
      )}
      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={keepFolders}
          onChange={(e) => change(folder, e.target.checked)}
          className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
        />
        Keep the sharer’s folders (off: just the music file, no enclosing
        folder)
      </label>
    </div>
  );
}

/** "Found on Soulseek": a watched wish is there now. Click to see it. */
export function SoulseekFoundToast({
  items,
  onOpen,
  onDismiss,
}: {
  items: WishItem[];
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (!items.length || hover) return;
    const t = window.setTimeout(onDismiss, 15_000);
    return () => window.clearTimeout(t);
  }, [items, hover, onDismiss]);
  if (!items.length) return null;
  const one = items.length === 1 ? items[0] : null;
  return (
    <div
      role="status"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="fixed bottom-6 left-1/2 z-toast w-80 -translate-x-1/2 animate-fade-in rounded-lg border border-sky-500/30 bg-card shadow-xl shadow-black/40"
    >
      <div className="flex items-start gap-3 p-3">
        <button onClick={onOpen} className="min-w-0 flex-1 text-left">
          <div className="text-xs font-medium text-sky-300">
            Found on Soulseek
          </div>
          <div className="truncate text-sm">
            {one
              ? `${one.artist} – ${one.title}${one.version ? ` (${one.version})` : ""}`
              : `${items.length} tracks you’re watching`}
          </div>
          <div className="text-xs text-muted-foreground">
            Click to see it on your wishlist
          </div>
        </button>
        <button
          onClick={onDismiss}
          title="Dismiss"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** Pick and share a folder (the Library, or another). */
async function shareFolder(
  folder: string | null | "pick",
): Promise<SoulseekStatus | null> {
  const chosen =
    folder === "pick" ? await window.djAgent?.pickFolder?.() : folder;
  if (folder === "pick" && !chosen) return null;
  return soulseekApi.share(chosen ?? null);
}

/** Settings: which folder is shared with other Soulseek users. */
function Sharing({
  status,
  onChange,
}: {
  status: SoulseekStatus;
  onChange: (s: SoulseekStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState<string | null>(null);
  useEffect(() => {
    void api.settings().then((s) => setLibrary(s.library_path));
  }, []);
  async function choose(folder: string | null | "pick") {
    setBusy(true);
    try {
      const s = await shareFolder(folder);
      if (s) onChange(s);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1.5 border-t border-border/60 pt-3">
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        Sharing
        {!status.sharing && (
          <span className={tagClass("amber")}>Recommended</span>
        )}
      </div>
      {status.sharing ? (
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            title={status.sharing}
          >
            Sharing{" "}
            {status.sharing === library ? "your Library" : status.sharing}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void choose("pick")}
          >
            Change…
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void choose(null)}
          >
            Stop sharing
          </Button>
        </div>
      ) : (
        <>
          <p className="text-xs text-amber-300/90">
            You’re not sharing anything. Most Soulseek users only send files to
            people who share something, so expect downloads to be turned down
            until you pick a folder.
          </p>
          <div className="flex gap-2">
            {library && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void choose(library)}
              >
                Share my Library
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void choose("pick")}
            >
              Choose a folder…
            </Button>
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Other Soulseek users can browse and download what’s in the shared
        folder.
      </p>
    </div>
  );
}

/** On the Soulseek page while nothing is shared: offer to share. */
export function ShareBanner() {
  const [status, setStatus] = useState<SoulseekStatus | null>(null);
  const [library, setLibrary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void soulseekApi
      .status()
      .then(setStatus)
      .catch(() => {});
    void api.settings().then((s) => setLibrary(s.library_path));
  }, []);
  if (!status?.signed_in_as || status.sharing) return null;
  async function choose(folder: string | "pick") {
    setBusy(true);
    try {
      const s = await shareFolder(folder);
      if (s) setStatus(s);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex items-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-6 py-2 text-xs text-amber-200">
      <span className="min-w-0 flex-1">
        Many people only send files to users who share. Share a folder so your
        downloads aren’t turned down.
      </span>
      {library && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void choose(library)}
        >
          Share my Library
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => void choose("pick")}
      >
        Choose a folder…
      </Button>
    </div>
  );
}

/** Which format Find on Soulseek recommends first, and Extended Mixes. */
/** Soulseek users whose files are never offered (their downloads never come,
 *  say): blocked here, or from a search result or a failed download. */
function BlockedUsers({
  blocked,
  onChange,
}: {
  blocked: string[];
  onChange: (blocked: string[]) => void;
}) {
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  async function set(username: string, on: boolean) {
    setErr(null);
    try {
      onChange(await soulseekApi.block(username, on));
      if (on) setName("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <div className="space-y-2 border-t border-border/60 pt-3">
      <div className="text-xs font-medium text-foreground">Blocked users</div>
      <p className="text-xs text-muted-foreground">
        Their files are left out of every search, Download set and Watch. Block
        someone from a search result or a download that won’t come too.
      </p>
      {blocked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {blocked.map((u) => (
            <span key={u} className={tagClass("muted", "gap-1 pr-1")}>
              {u}
              <button
                onClick={() => void set(u, false)}
                title={`Unblock ${u}`}
                aria-label={`Unblock ${u}`}
                className="rounded hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void set(name.trim(), true);
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Soulseek username"
          autoComplete="off"
          className="h-8 text-xs"
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!name.trim()}
        >
          Block
        </Button>
      </form>
      {err && <p className="text-xs text-red-300">{err}</p>}
    </div>
  );
}

function DownloadPrefsSetting() {
  const [prefs, setPrefs] = useState<{
    format: DownloadFormat;
    extended: boolean;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void api.settings().then((s) =>
      setPrefs({
        format: s.preferred_format ?? "lossless",
        extended: !!s.prefer_extended,
      }),
    );
  }, []);
  if (!prefs) return null;
  return (
    <div className="space-y-2 border-t border-border/60 pt-3">
      <div className="text-xs font-medium text-foreground">
        What to download
      </div>
      <p className="text-xs text-muted-foreground">
        Find on Soulseek recommends this and lists it first. Other good files
        still show, after it.
      </p>
      <DownloadPrefsFields
        format={prefs.format}
        extended={prefs.extended}
        onChange={async (change) => {
          setErr(null);
          const before = prefs;
          setPrefs({ ...prefs, ...change });
          try {
            await api.setDownloadPrefs(change);
          } catch (e) {
            setPrefs(before);
            setErr(e instanceof Error ? e.message : String(e));
          }
        }}
      />
      {err && <p className="text-xs text-red-300">{err}</p>}
    </div>
  );
}
