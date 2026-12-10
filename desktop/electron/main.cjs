// Electron main process. Spawns the Python sidecar (the FastAPI core) on a
// loopback port and loads the React app — Vite dev server in dev, the built
// files in production. CommonJS (.cjs) so it stays simple despite "type":"module".
const {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  dialog,
  session,
  shell,
} = require("electron");
const { spawn } = require("node:child_process");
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
const FIXED_PORT = Number(process.env.DJ_AGENT_API_PORT) || (app.isPackaged ? 0 : 8766);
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
    const exe = path.join(process.resourcesPath, "sidecar", IS_WIN ? "dj-agent-api.exe" : "dj-agent-api");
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
  if (sidecar && !sidecar.killed) sidecar.kill("SIGTERM");
  sidecar = null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0f0f11",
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
      win.webContents.executeJavaScript("document.exitFullscreen().catch(() => {})");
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

// "Open in Spotify": the Spotify desktop app if it's installed (it registers
// spotify: links), else the web player. Only well-formed Spotify links pass.
const SPOTIFY_URI = /^spotify:(track|album|playlist|artist):[A-Za-z0-9]{10,40}$/;
const SPOTIFY_WEB = /^https:\/\/open\.spotify\.com\/(track|album|playlist|artist)\/[A-Za-z0-9]{10,40}(\?.*)?$/;
// ---- 1001Tracklists, in the app --------------------------------------------
// A window just for 1001tracklists.com with its own persistent session, so the
// user signs in once and stays signed in (the app never sees the password: it's
// typed into the site's own page; only the site's cookie is kept, on disk).
// Sandboxed, no preload, no permissions; only 1001Tracklists pages open in it,
// anything else goes to the browser. The site only searches by form (a POST),
// so a search is sent as one.
const TL_SESSION = "persist:1001tracklists";
const TL_HOSTS = /(^|\.)(1001tracklists\.com|1001\.tl)$/i;
let tlWin = null;

const isTracklistsUrl = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && TL_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
};

function tracklistsWindow() {
  if (tlWin && !tlWin.isDestroyed()) return tlWin;
  const tlSession = session.fromPartition(TL_SESSION);
  // Nothing but writing to the clipboard (its export's "Copy & Close").
  const allowed = (perm) => perm === "clipboard-sanitized-write";
  tlSession.setPermissionRequestHandler((_wc, perm, done) => done(allowed(perm)));
  tlSession.setPermissionCheckHandler((_wc, perm) => allowed(perm));
  tlWin = new BrowserWindow({
    width: 1200,
    height: 860,
    title: "1001Tracklists",
    backgroundColor: "#111111",
    webPreferences: {
      partition: TL_SESSION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const guard = (event, url) => {
    if (isTracklistsUrl(url)) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  };
  tlWin.webContents.on("will-navigate", guard);
  tlWin.webContents.on("will-redirect", guard);
  tlWin.webContents.setWindowOpenHandler(({ url }) => {
    if (isTracklistsUrl(url)) tlWin.loadURL(url);
    else if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  tlWin.on("closed", () => (tlWin = null));
  return tlWin;
}

// Open 1001Tracklists in the app: its search results for `query`, or a page of
// the site (`url`, e.g. a set's tracklist), or its home page.
ipcMain.handle("open-1001", async (event, { query, url } = {}) => {
  if (!fromApp(event)) return false;
  const w = tracklistsWindow();
  const q = typeof query === "string" ? query.trim().slice(0, 200) : "";
  if (q.length >= 2) {
    const body = new URLSearchParams({ main_search: q, search_selection: "9" });
    await w.loadURL("https://www.1001tracklists.com/search/result.php", {
      postData: [{ type: "rawData", bytes: Buffer.from(body.toString()) }],
      extraHeaders: "Content-Type: application/x-www-form-urlencoded",
    });
  } else if (typeof url === "string" && isTracklistsUrl(url)) {
    await w.loadURL(url);
  } else if (!w.webContents.getURL()) {
    await w.loadURL("https://www.1001tracklists.com/");
  }
  w.show();
  w.focus();
  return true;
});

// What's on the clipboard, for "Paste from clipboard" after copying a
// tracklist (text only; read only when the user clicks).
ipcMain.handle("read-clipboard", (event) =>
  fromApp(event) ? clipboard.readText().slice(0, 100_000) : "",
);

ipcMain.handle("open-spotify", async (event, uri, url) => {
  if (!fromApp(event)) return false;
  const appInstalled = SPOTIFY_URI.test(uri ?? "") && !!app.getApplicationNameForProtocol("spotify:");
  if (appInstalled) {
    try {
      await shell.openExternal(uri);
      return "app";
    } catch {
      /* fall through to the web player */
    }
  }
  if (SPOTIFY_WEB.test(url ?? "")) {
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
  return firstPath(win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts));
});

// YouTube's embedded player refuses pages that don't say where they're
// embedded (its "Error 153"), and the app's page is a file:// URL with no
// referrer. Identify the app on just the player's requests.
const PLAYER_REFERRER = "https://github.com/danielcagostinho/dj-agent-test";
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

app.whenReady().then(async () => {
  identifyToYouTube();
  await startSidecar(); // before the window, whose preload reads the port
  createWindow();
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
