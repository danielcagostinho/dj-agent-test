// Electron main process. Spawns the Python sidecar (the FastAPI core) on a
// loopback port and loads the React app — Vite dev server in dev, the built
// files in production. CommonJS (.cjs) so it stays simple despite "type":"module".
const {
  app,
  BrowserWindow,
  WebContentsView,
  clipboard,
  ipcMain,
  dialog,
  session,
  shell,
} = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const net = require("node:net");

const IS_DEV = process.env.DJ_DEV === "1";
// Sidecar port. A packaged app takes a free port the OS hands out each launch, so
// nothing already squatting a well-known port can receive the launch token. A dev
// run stays on 8766 (the Vite-only browser fallback in src/lib/api.ts expects it).
// DJ_AGENT_API_PORT overrides either. The preload asks for it (see "api-base").
const FIXED_PORT =
  Number(process.env.DJ_AGENT_API_PORT) || (app.isPackaged ? 0 : 8766);
let apiPort = FIXED_PORT;
const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

// A fresh secret per launch: the sidecar refuses any request without it, so only
// this app's window can drive it (not other software, not web pages that reach
// 127.0.0.1). Handed to the sidecar via env and to the window via the preload.
const API_TOKEN = crypto.randomBytes(32).toString("hex");

// Where the app's own UI is served from; nothing else may load in its window.
const APP_ORIGIN = IS_DEV ? "http://localhost:5173" : "file://";
const isAppUrl = (url) => url.startsWith(APP_ORIGIN);

// electron/ → desktop/ → repo root (where api/ and .venv/ live).
const REPO_ROOT = path.resolve(__dirname, "..", "..");

/** How to launch the sidecar: the PyInstaller-frozen binary bundled into a
    packaged app's resources, or the repo's venv python when running from source. */
function sidecarCommand() {
  const portArgs = ["--port", String(apiPort)];
  if (app.isPackaged) {
    const exe = path.join(
      process.resourcesPath,
      "sidecar",
      IS_WIN ? "dj-agent-api.exe" : "dj-agent-api",
    );
    return { bin: exe, args: portArgs, cwd: path.dirname(exe) };
  }
  const py = IS_WIN
    ? path.join(REPO_ROOT, ".venv", "Scripts", "python.exe")
    : path.join(REPO_ROOT, ".venv", "bin", "python");
  return { bin: py, args: ["-m", "api.server", ...portArgs], cwd: REPO_ROOT };
}

let sidecar = null;
let win = null;

/** A loopback port nothing is listening on right now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// One start at a time: picking a port is async, so a second call (e.g. a quick
// double Dock click) must not race in and spawn another sidecar.
let starting = null;
function startSidecar() {
  starting ??= launchSidecar().finally(() => (starting = null));
  return starting;
}

async function launchSidecar() {
  if (sidecar) return;
  if (!FIXED_PORT) apiPort = await freePort();
  const { bin, args, cwd } = sidecarCommand();
  if (!fs.existsSync(bin)) {
    console.error(`[dj-agent] no sidecar at ${bin} — not started`);
    return;
  }
  const proc = spawn(bin, args, {
    cwd,
    env: {
      ...process.env,
      DJ_AGENT_API_PORT: String(apiPort),
      DJ_AGENT_API_TOKEN: API_TOKEN,
      // For the app's proxy (worker/): which app version a tester is on.
      DJ_AGENT_VERSION: app.getVersion(),
      // The bundled slskd (Soulseek), run by the sidecar.
      ...(app.isPackaged
        ? { DJ_AGENT_SLSKD_DIR: path.join(process.resourcesPath, "slskd") }
        : {}),
    },
    windowsHide: true,
  });
  sidecar = proc;
  proc.stdout.on("data", (d) => process.stdout.write(`[api] ${d}`));
  proc.stderr.on("data", (d) => process.stderr.write(`[api] ${d}`));
  proc.on("exit", (code) => {
    console.log(`[dj-agent] sidecar exited ${code}`);
    if (sidecar === proc) sidecar = null; // a later restart may already own the slot
  });
}

function stopSidecar() {
  if (sidecar && !sidecar.killed) {
    // Windows has no SIGTERM: end the whole tree, so the sidecar's slskd goes too.
    if (IS_WIN && sidecar.pid) {
      try {
        spawnSync("taskkill", ["/PID", String(sidecar.pid), "/T", "/F"], {
          windowsHide: true,
        });
      } catch {
        sidecar.kill();
      }
    } else sidecar.kill("SIGTERM");
  }
  sidecar = null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0f0f11",
    // Windows/Linux dev runs (a packaged app uses the icon it was built with).
    ...(!app.isPackaged && !IS_MAC
      ? { icon: path.join(__dirname, "..", "resources", "icon.png") }
      : {}),
    // macOS: frameless with inset traffic lights (the UI leaves room for them).
    // Windows/Linux: keep the native frame so the window controls exist.
    ...(IS_MAC ? { titleBarStyle: "hiddenInset" } : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Never let the window leave the app's own UI: block navigation elsewhere and
  // new windows; send http(s) links to the system browser instead.
  // A video made full screen (the YouTube/SoundCloud player's own button)
  // exits on Esc, as in a browser; Electron doesn't do that by itself.
  let videoFullScreen = false;
  win.webContents.on("enter-html-full-screen", () => (videoFullScreen = true));
  win.webContents.on("leave-html-full-screen", () => (videoFullScreen = false));
  win.webContents.on("before-input-event", (event, input) => {
    if (videoFullScreen && input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      win.webContents.executeJavaScript(
        "document.exitFullscreen().catch(() => {})",
      );
    }
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Web links open in the browser; mailto: (tester reports) in the mail app.
    if (/^(https?:\/\/|mailto:)/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  if (IS_DEV) {
    win.loadURL("http://localhost:5173");
    // The inspector only on request: DJ_DEVTOOLS=1.
    if (process.env.DJ_DEVTOOLS === "1")
      win.webContents.openDevTools({ mode: "detach" });
  } else {
    win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  win.on("closed", () => (win = null));
}

function firstPath(res) {
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
}

// Only answer IPC from the app's own UI (never from anything that got loaded
// into a frame).
const fromApp = (event) => isAppUrl(event.senderFrame?.url ?? "");

// The preload reads the sidecar's URL + token from here, so they live in one place.
ipcMain.on("api-base", (event) => {
  event.returnValue = fromApp(event) ? `http://127.0.0.1:${apiPort}` : "";
});
ipcMain.on("api-token", (event) => {
  event.returnValue = fromApp(event) ? API_TOKEN : "";
});

// Opening a catalogue page: Deezer's site. Wishes saved before the app dropped
// Spotify can still carry a Spotify link: the Spotify desktop app if it's
// installed (it registers spotify: links), else its web player. Only
// well-formed Deezer and Spotify links pass.
const SPOTIFY_URI =
  /^spotify:(track|album|playlist|artist):[A-Za-z0-9]{10,40}$/;
const SPOTIFY_WEB =
  /^https:\/\/open\.spotify\.com\/(track|album|playlist|artist)\/[A-Za-z0-9]{10,40}(\?.*)?$/;
const DEEZER_WEB =
  /^https:\/\/www\.deezer\.com\/(?:[a-z]{2}\/)?(track|album|artist)\/\d{1,20}$/;
// ---- 1001Tracklists, in the app --------------------------------------------
// A page of 1001tracklists.com shown inside the main window (a WebContentsView
// laid over the window's 1001Tracklists panel) with its own persistent
// session, so the user signs in once and stays signed in (the app never sees
// the password: it's typed into the site's own page; only the site's cookie is
// kept, on disk). Sandboxed, no preload, no permissions but clipboard writes;
// only 1001Tracklists pages open in it, anything else goes to the browser. The
// site only searches by form (a POST), so a search is sent as one.
const TL_SESSION = "persist:1001tracklists";
const TL_HOSTS = /(^|\.)(1001tracklists\.com|1001\.tl)$/i;
let tlView = null;
const AD_HOSTS = new RegExp(
  "(^|\\.)(" +
    [
      "doubleclick\\.net",
      "googlesyndication\\.com",
      "googleadservices\\.com",
      "adservice\\.google\\.com",
      "amazon-adsystem\\.com",
      "adnxs\\.com",
      "taboola\\.com",
      "outbrain\\.com",
      "criteo\\.(com|net)",
      "pubmatic\\.com",
      "rubiconproject\\.com",
      "openx\\.net",
      "casalemedia\\.com",
      "moatads\\.com",
      "adsrvr\\.org",
      "smartadserver\\.com",
      "media\\.net",
      "popads\\.net",
      "popcash\\.net",
      "propellerads\\.com",
      "adsterra\\.com",
      "exoclick\\.com",
      "yieldmo\\.com",
      "sharethrough\\.com",
      "teads\\.tv",
      "33across\\.com",
      "lijit\\.com",
      "sovrn\\.com",
      "indexww\\.com",
      "3lift\\.com",
    ].join("|") +
    ")$",
  "i",
);
let tlShown = false;

const isTracklistsUrl = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && TL_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
};

function tracklistsView() {
  if (tlView && !tlView.webContents.isDestroyed()) return tlView;
  const tlSession = session.fromPartition(TL_SESSION);
  // Nothing but writing to the clipboard (its export's "Copy & Close").
  const allowed = (perm) => perm === "clipboard-sanitized-write";
  tlSession.setPermissionRequestHandler((_wc, perm, done) =>
    done(allowed(perm)),
  );
  tlSession.setPermissionCheckHandler((_wc, perm) => allowed(perm));
  // Common ad networks: blocked in this panel only (they're where the pop-ups
  // come from, and the page is lighter without them).
  tlSession.webRequest.onBeforeRequest(
    { urls: ["<all_urls>"] },
    (details, done) => {
      let host = "";
      try {
        host = new URL(details.url).hostname;
      } catch {
        /* leave it */
      }
      done({ cancel: AD_HOSTS.test(host) });
    },
  );
  tlView = new WebContentsView({
    webPreferences: {
      partition: TL_SESSION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const wc = tlView.webContents;
  // Stay on 1001Tracklists. Anything else (ads especially: they open pop-ups
  // and redirect on their own) is blocked outright, never sent to the browser.
  const guard = (event, url) => {
    if (!isTracklistsUrl(url)) event.preventDefault();
  };
  wc.on("will-navigate", guard);
  wc.on("will-redirect", guard);
  wc.setWindowOpenHandler(({ url }) => {
    if (isTracklistsUrl(url)) wc.loadURL(url);
    return { action: "deny" };
  });
  // Signed in? Only which of the header's icons is there: "sign out" when
  // signed in, "sign in"/"sign up" when not (nothing else, not the username).
  let signedIn = null;
  const SIGNED_IN = `document.querySelector(".fa-sign-out") ? true
    : document.querySelector(".fa-sign-in, .fa-user-plus") ? false : null`;
  // Tell the panel's toolbar where the page is.
  const report = () =>
    win?.webContents.send("tl-state", {
      title: wc.getTitle(),
      url: wc.getURL(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      signedIn,
    });
  wc.on("did-stop-loading", async () => {
    try {
      const found = await wc.executeJavaScript(SIGNED_IN, true);
      if (found !== null) signedIn = found;
    } catch {
      /* page went away */
    }
    report();
  });
  for (const ev of [
    "did-start-loading",
    "did-stop-loading",
    "did-navigate",
    "did-navigate-in-page",
    "page-title-updated",
  ])
    wc.on(ev, report);
  return tlView;
}

// Open 1001Tracklists in the app: its search results for `query`, or a page of
// the site (`url`, e.g. a set's tracklist), or where it was left (else home).
ipcMain.handle("open-1001", async (event, { query, url, signin } = {}) => {
  if (!fromApp(event)) return false;
  const wc = tracklistsView().webContents;
  const q = typeof query === "string" ? query.trim().slice(0, 200) : "";
  if (q.length >= 2) {
    const body = new URLSearchParams({ main_search: q, search_selection: "9" });
    void wc.loadURL("https://www.1001tracklists.com/search/result.php", {
      postData: [{ type: "rawData", bytes: Buffer.from(body.toString()) }],
      extraHeaders: "Content-Type: application/x-www-form-urlencoded",
    });
  } else if (typeof url === "string" && isTracklistsUrl(url)) {
    void wc.loadURL(url);
  } else if (signin) {
    // The site's sign-in page (its "Sign up now!" is there too).
    void wc.loadURL("https://www.1001tracklists.com/action/login.html");
  } else if (!wc.getURL()) {
    void wc.loadURL("https://www.1001tracklists.com/");
  }
  return true;
});

// The panel's page area, in window pixels (null: the panel is closed).
ipcMain.on("tl-bounds", (event, b) => {
  if (!fromApp(event) || !win || !tlView) return;
  if (!b) {
    if (tlShown) win.contentView.removeChildView(tlView);
    tlShown = false;
    return;
  }
  if (!tlShown) win.contentView.addChildView(tlView);
  tlShown = true;
  tlView.setBounds({
    x: Math.round(b.x),
    y: Math.round(b.y),
    width: Math.max(0, Math.round(b.width)),
    height: Math.max(0, Math.round(b.height)),
  });
});

// "Copy tracklist": on the tracklist page the user is viewing, and only when
// they click, use the site's own export (the same text its "Copy & Close"
// gives) and put it on the clipboard. Nothing else on the page is read.
const COPY_EXPORT = `(async () => {
  const btn = document.querySelector('i[id^="btn_export_tl_"]');
  if (!btn) return { error: "no-export" };
  btn.click();
  for (let i = 0; i < 40; i++) {
    const box = document.querySelector("#msgBoxTxt");
    if (box && box.value.trim()) {
      const text = box.value;
      box.closest(".modal")?.querySelector("button.close")?.click();
      return { text };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { error: "no-text" };
})()`;

ipcMain.handle("tl-copy", async (event) => {
  if (!fromApp(event) || !tlView) return { error: "closed" };
  const wc = tlView.webContents;
  if (!/\/tracklist\//.test(wc.getURL())) return { error: "not-tracklist" };
  try {
    const result = await wc.executeJavaScript(COPY_EXPORT, true);
    if (!result?.text) return { error: result?.error ?? "no-text" };
    const text = String(result.text).slice(0, 100_000);
    clipboard.writeText(text);
    // The text too, for importing straight into a set or the wishlist.
    return {
      text,
      url: wc.getURL(),
      lines: text.split("\n").filter((l) => / - /.test(l)).length,
    };
  } catch {
    return { error: "failed" }; // e.g. the site sent the user to sign in
  }
});

ipcMain.on("tl-nav", (event, action) => {
  if (!fromApp(event) || !tlView) return;
  const wc = tlView.webContents;
  if (action === "back" && wc.navigationHistory.canGoBack())
    wc.navigationHistory.goBack();
  else if (action === "forward" && wc.navigationHistory.canGoForward())
    wc.navigationHistory.goForward();
  else if (action === "reload") wc.reload();
});

// ---- Soulseek, in the app ---------------------------------------------------
// The sidecar runs the bundled slskd (127.0.0.1, a fresh port and secrets each
// launch). Its own web app is shown in a view laid over the window's Soulseek
// page, signed in with a token the sidecar gets for it. The view stays on
// slskd's address; links elsewhere open in the browser.
let skView = null;
let skShown = false;
let skBase = null;

async function sidecarJSON(pathname) {
  const res = await fetch(`http://127.0.0.1:${apiPort}${pathname}`, {
    headers: { "X-DJ-Agent-Token": API_TOKEN },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `failed (${res.status})`);
  return data;
}

function soulseekView() {
  if (skView && !skView.webContents.isDestroyed()) return skView;
  skView = new WebContentsView({
    webPreferences: {
      partition: "slskd",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const wc = skView.webContents;
  const ours = (url) => !!skBase && url.startsWith(`${skBase}/`);
  const guard = (event, url) => {
    if (!ours(url)) event.preventDefault();
  };
  wc.on("will-navigate", guard);
  wc.on("will-redirect", guard);
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  session
    .fromPartition("slskd")
    .setPermissionRequestHandler((_wc, _perm, done) => done(false));
  return skView;
}

// Open the Soulseek page: slskd's home, or a search (`searchId`) the window
// just started for a wishlist track.
ipcMain.handle("open-soulseek", async (event, { searchId } = {}) => {
  if (!fromApp(event)) return { error: "not allowed" };
  let web;
  try {
    web = await sidecarJSON("/api/soulseek/web");
  } catch (err) {
    return { error: String(err.message || err) };
  }
  const wc = soulseekView().webContents;
  const fresh = skBase !== web.url;
  skBase = web.url;
  const target =
    typeof searchId === "string" && /^[\w-]{1,64}$/.test(searchId)
      ? `${skBase}/searches/${searchId}`
      : null;
  if (fresh || !wc.getURL().startsWith(skBase)) {
    // Sign slskd's web app in: its token goes in its own storage first.
    await wc.loadURL(`${skBase}/robots.txt`);
    await wc.executeJavaScript(
      // Dark, like the app, unless the user switched slskd's theme themselves.
      `localStorage.setItem("slskd-token", ${JSON.stringify(web.token)});
       if (!localStorage.getItem("slskd-theme")) localStorage.setItem("slskd-theme", "dark");`,
    );
    await wc.loadURL(target || `${skBase}/searches`);
  } else if (target) {
    await wc.loadURL(target);
  }
  placeSoulseek(); // the page may have sent its area before the view existed
  return { ok: true };
});

// The Soulseek page's area, in window pixels (null: the page is closed). Kept,
// so a view created after the page sent its area (the first open after launch
// waits on the sidecar) is still put in place.
let skArea = null;
function placeSoulseek() {
  if (!win || !skView) return;
  if (!skArea) {
    if (skShown) win.contentView.removeChildView(skView);
    skShown = false;
    return;
  }
  if (!skShown) win.contentView.addChildView(skView);
  skShown = true;
  skView.setBounds({
    x: Math.round(skArea.x),
    y: Math.round(skArea.y),
    width: Math.max(0, Math.round(skArea.width)),
    height: Math.max(0, Math.round(skArea.height)),
  });
}
ipcMain.on("sk-bounds", (event, b) => {
  if (!fromApp(event)) return;
  skArea = b || null;
  placeSoulseek();
});

// "Remove": a staging download (e.g. poor quality) or a duplicate copy in the
// library. Moves the file to the Trash (so it can be put back), only after the
// user confirms in the window, and only for a file inside that saved folder:
// the folders are read from the sidecar's settings, never taken from the window.
async function trashInside(filePath, folderKey) {
  if (typeof filePath !== "string") return false;
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}/api/settings`, {
      headers: { "X-DJ-Agent-Token": API_TOKEN },
    });
    const base = (await res.json())[folderKey];
    if (!base) return false;
    const target = fs.realpathSync(filePath);
    const root = fs.realpathSync(base);
    if (!target.startsWith(root + path.sep) || !fs.statSync(target).isFile())
      return false;
    await shell.trashItem(target);
    return true;
  } catch {
    return false; // gone already, or not removable
  }
}
ipcMain.handle("trash-staging-file", (event, filePath) =>
  fromApp(event) ? trashInside(filePath, "staging_path") : false,
);
ipcMain.handle("trash-library-file", (event, filePath) =>
  fromApp(event) ? trashInside(filePath, "library_path") : false,
);

// Show one of the app's own logs in Finder / File Explorer (Settings →
// Soulseek, a "didn't start" message, Report a problem). Only these two files,
// chosen here: the window can't name a path.
const APP_DIR = path.join(os.homedir(), ".dj-agent-test-app");
const LOGS = {
  soulseek: path.join(APP_DIR, "slskd", "slskd.log"),
  app: path.join(APP_DIR, "logs", "sidecar.log"),
};
ipcMain.handle("show-log", async (event, which) => {
  if (!fromApp(event) || !Object.hasOwn(LOGS, which)) return false;
  const file = LOGS[which];
  if (fs.existsSync(file)) {
    shell.showItemInFolder(file);
    return true;
  }
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) return false;
  return (await shell.openPath(dir)) === "";
});

// What's on the clipboard, for "Paste from clipboard" after copying a
// tracklist (text only; read only when the user clicks).
ipcMain.handle("read-clipboard", (event) =>
  fromApp(event) ? clipboard.readText().slice(0, 100_000) : "",
);

ipcMain.handle("open-link", async (event, uri, url) => {
  if (!fromApp(event)) return false;
  const appInstalled =
    SPOTIFY_URI.test(uri ?? "") &&
    !!app.getApplicationNameForProtocol("spotify:");
  if (appInstalled) {
    try {
      await shell.openExternal(uri);
      return "app";
    } catch {
      /* fall through to the web player */
    }
  }
  if (SPOTIFY_WEB.test(url ?? "") || DEEZER_WEB.test(url ?? "")) {
    await shell.openExternal(url);
    return "web";
  }
  return false;
});

// Native folder chooser for the setup screen (library / staging folders).
ipcMain.handle("pick-folder", async (event) => {
  if (!fromApp(event)) return null;
  const opts = { properties: ["openDirectory", "createDirectory"] };
  const win = BrowserWindow.getFocusedWindow();
  return firstPath(
    win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts),
  );
});

// Native chooser for Rekordbox's exported collection (an .xml file).
ipcMain.handle("pick-rekordbox-xml", async (event) => {
  if (!fromApp(event)) return null;
  const opts = {
    properties: ["openFile"],
    filters: [{ name: "Rekordbox collection (XML)", extensions: ["xml"] }],
  };
  const win = BrowserWindow.getFocusedWindow();
  return firstPath(
    win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts),
  );
});

// YouTube's embedded player refuses pages that don't say where they're
// embedded (its "Error 153"), and the app's page is a file:// URL with no
// referrer. Identify the app on just the player's requests.
const PLAYER_REFERRER = "https://github.com/danielcagostinho/dj-agent-releases";
function identifyToYouTube() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ["https://www.youtube-nocookie.com/*"] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      if (!headers.Referer) headers.Referer = PLAYER_REFERRER;
      callback({ requestHeaders: headers });
    },
  );
}

// Deezer cover art: its image server refuses bursts (a page of search results
// is one), so the window's cover requests go through the sidecar, which fetches
// them gently and keeps them on disk (/api/cover).
function coversViaSidecar() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ["https://*.dzcdn.net/images/*"] },
    (details, callback) => {
      if (!apiPort || details.resourceType !== "image") return callback({});
      const to = `http://127.0.0.1:${apiPort}/api/cover?u=${encodeURIComponent(details.url)}&token=${API_TOKEN}`;
      callback({ redirectURL: to });
    },
  );
}

// In-app updates (Windows): the newest release's installer is downloaded in the
// background, checked against the release's SHA256SUMS.txt, and installed
// silently when the user clicks "Restart to update". macOS can't replace an
// unsigned app this way, so there the window only links to the download.
// DJ_UPDATE_CHECK=1 turns it on in a dev run, to try it.
const updates = require("./updates.cjs");
const RELEASES_API =
  "https://api.github.com/repos/danielcagostinho/dj-agent-releases/releases/latest";
let updateReady = null; // { version, file }
let checking = false; // one download at a time (the timer and a forced update)

async function checkForUpdate() {
  if (updateReady || checking) return;
  checking = true;
  try {
    const res = await fetch(RELEASES_API, {
      headers: {
        "User-Agent": "dj-agent-test",
        Accept: "application/vnd.github+json",
      },
    });
    if (!res.ok) return;
    const found = updates.findUpdate(
      await res.json(),
      app.getVersion(),
      process.platform,
      process.arch,
    );
    if (!found) return;
    const sumsRes = await fetch(found.sums);
    if (!sumsRes.ok) return;
    const sha256 = updates.expectedSha256(
      await sumsRes.text(),
      found.installer.name,
    );
    if (!sha256) return;
    const dir = path.join(app.getPath("temp"), "dj-agent-test-update");
    fs.rmSync(dir, { recursive: true, force: true }); // older downloads
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, found.installer.name);
    await updates.downloadVerified(
      found.installer.browser_download_url,
      sha256,
      file,
    );
    updateReady = { version: found.version, file };
    win?.webContents.send("update-ready", found.version);
  } catch (err) {
    console.error(`update check failed: ${err.message}`);
  } finally {
    checking = false;
  }
}

function startUpdateChecks() {
  if (!IS_WIN || !(app.isPackaged || process.env.DJ_UPDATE_CHECK === "1"))
    return;
  setTimeout(checkForUpdate, 20_000); // after launch settles
  setInterval(checkForUpdate, 15 * 60 * 1000);
}

// Forced updates: the proxy (Worker) says which version is the oldest it still
// answers (its MIN_VERSION). Below that the window shows only "Update required"
// (Windows downloads the update straight away). Can't reach it: carry on.
const PROXY = (
  process.env.DJ_AGENT_PROXY ||
  "https://dj-agent-test-spotify.dj-agent-test-spotify-proxy.workers.dev"
).replace(/\/+$/, "");
let updateRequired = null; // the version to update to, when this one is too old

async function checkRequired() {
  try {
    const res = await fetch(`${PROXY}/version`, {
      headers: {
        "X-DJ-Agent-Client": `dj-agent-test/${app.getVersion()} (${process.platform})`,
      },
    });
    if (!res.ok) return;
    const required = updates.requiredUpdate(await res.json(), app.getVersion());
    if (required !== updateRequired) {
      updateRequired = required;
      win?.webContents.send("update-required", required);
    }
    if (required && IS_WIN) void checkForUpdate();
  } catch (err) {
    console.error(`version check failed: ${err.message}`);
  }
}

function startRequiredChecks() {
  if (!(app.isPackaged || process.env.DJ_UPDATE_CHECK === "1")) return;
  void checkRequired();
  setInterval(checkRequired, 15 * 60 * 1000);
}

ipcMain.handle("update-required", (event) =>
  fromApp(event) ? updateRequired : null,
);
ipcMain.handle("update-ready", (event) =>
  fromApp(event) ? (updateReady?.version ?? null) : null,
);
ipcMain.handle("install-update", (event) => {
  if (!fromApp(event) || !updateReady) return false;
  // electron-builder's NSIS installer: --updated skips the "app is running"
  // prompt, /S installs silently into the same place, --force-run reopens it.
  spawn(updateReady.file, ["--updated", "/S", "--force-run"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
  app.quit(); // stops the sidecar (and its slskd) so the installer can replace them
  return true;
});

app.whenReady().then(async () => {
  // A packaged app carries its icon (resources/icon.png, made into the .icns
  // and .ico by electron-builder); a dev run shows it in the Dock too.
  if (!app.isPackaged && IS_MAC) {
    app.dock?.setIcon(path.join(__dirname, "..", "resources", "icon.png"));
  }
  identifyToYouTube();
  coversViaSidecar();
  await startSidecar(); // before the window, whose preload reads the port
  createWindow();
  startUpdateChecks();
  startRequiredChecks();
  app.on("activate", () => {
    // macOS keeps the app alive after its window closes (which stops the
    // sidecar), so reopening from the Dock has to bring the sidecar back too.
    if (BrowserWindow.getAllWindows().length === 0) {
      startSidecar().then(createWindow);
    }
  });
});

app.on("window-all-closed", () => {
  stopSidecar();
  if (process.platform !== "darwin") app.quit();
});
app.on("before-quit", stopSidecar);
