// Runs in the renderer with contextIsolation. Exposes only the API base URL + token
// and a folder picker — no Node access leaks to the page. The sidecar's port comes from
// main.cjs (it differs between the packaged app and a dev run).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("djAgent", {
  apiBase: ipcRenderer.sendSync("api-base"),
  // Per-launch secret the sidecar requires on every request.
  apiToken: ipcRenderer.sendSync("api-token"),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  // Show the Soulseek ("soulseek") or app ("app") log in Finder / File Explorer.
  showLog: (which) => ipcRenderer.invoke("show-log", which),
  // Rekordbox's exported collection XML (Settings → Rekordbox).
  pickRekordboxXml: () => ipcRenderer.invoke("pick-rekordbox-xml"),
  // Opens a catalogue page (Deezer; an older wish's Spotify link in the
  // Spotify app if installed, else its web player).
  openLink: (uri, url) => ipcRenderer.invoke("open-link", uri, url),
  // 1001Tracklists inside the window (signed in once, kept): search results
  // for a query, a page of the site, or where it was left. The panel tells
  // the app where to draw it, drives its back/forward/reload, and hears its
  // title, address and loading state.
  open1001: (opts) => ipcRenderer.invoke("open-1001", opts ?? {}),
  // Soulseek: the app's slskd, its own web app shown inside the window.
  openSoulseek: (opts) => ipcRenderer.invoke("open-soulseek", opts ?? {}),
  setSoulseekBounds: (b) => ipcRenderer.send("sk-bounds", b),
  setTracklistsBounds: (b) => ipcRenderer.send("tl-bounds", b),
  tracklistsNav: (action) => ipcRenderer.send("tl-nav", action),
  // The tracklist on the page being viewed, via the site's own export, onto
  // the clipboard (only when the user clicks).
  copyTracklist: () => ipcRenderer.invoke("tl-copy"),
  onTracklistsState: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on("tl-state", listener);
    return () => ipcRenderer.removeListener("tl-state", listener);
  },
  // Text on the clipboard, when the user asks to paste a copied tracklist.
  readClipboard: () => ipcRenderer.invoke("read-clipboard"),
  // In-app update (Windows): the version downloaded and ready to install, if
  // any; told again when one finishes downloading; installed on request.
  updateReady: () => ipcRenderer.invoke("update-ready"),
  onUpdateReady: (cb) => {
    const listener = (_e, version) => cb(version);
    ipcRenderer.on("update-ready", listener);
    return () => ipcRenderer.removeListener("update-ready", listener);
  },
  installUpdate: () => ipcRenderer.invoke("install-update"),
  // Forced update: the version to update to when this one is too old (null
  // when it's fine); told again whenever that changes.
  updateRequired: () => ipcRenderer.invoke("update-required"),
  onUpdateRequired: (cb) => {
    const listener = (_e, version) => cb(version);
    ipcRenderer.on("update-required", listener);
    return () => ipcRenderer.removeListener("update-required", listener);
  },
  // Moves a staging file to the Trash (only inside the staging folder).
  trashStagingFile: (path) => ipcRenderer.invoke("trash-staging-file", path),
  // Moves a library file to the Trash (a duplicate copy; only inside the library).
  trashLibraryFile: (path) => ipcRenderer.invoke("trash-library-file", path),
});
