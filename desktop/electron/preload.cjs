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
  // Opens 1001Tracklists' own search results for a query in the browser.
  search1001: (query) => ipcRenderer.invoke("search-1001", query),
});
