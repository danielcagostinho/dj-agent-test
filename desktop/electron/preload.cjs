// Runs in the renderer with contextIsolation. Exposes only the API base URL + token
// and a folder picker — no Node access leaks to the page. The sidecar's port comes from
// main.cjs (it differs between the packaged app and a dev run).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("djAgent", {
  apiBase: ipcRenderer.sendSync("api-base"),
  // Per-launch secret the sidecar requires on every request.
  apiToken: ipcRenderer.sendSync("api-token"),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  // Opens a Spotify link in the Spotify app if installed, else the web player.
  openSpotify: (uri, url) => ipcRenderer.invoke("open-spotify", uri, url),
  // 1001Tracklists inside the window (signed in once, kept): search results
  // for a query, a page of the site, or where it was left. The panel tells
  // the app where to draw it, drives its back/forward/reload, and hears its
  // title, address and loading state.
  open1001: (opts) => ipcRenderer.invoke("open-1001", opts ?? {}),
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
});
