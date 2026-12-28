import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import pkg from "./package.json";

// Content-Security-Policy for the packaged app: only our own scripts, and network
// access only to the local sidecar. Build-only: Vite's dev server needs inline
// scripts for hot reload.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Cover art (Spotify; YouTube/SoundCloud set artwork). Images only: API calls
  // go through the sidecar.
  "img-src 'self' data: blob: http://127.0.0.1:* https://*.scdn.co https://*.spotifycdn.com https://i.ytimg.com https://*.sndcdn.com https://*.dzcdn.net https://*.mzstatic.com",
  // Saved sets: only YouTube's and SoundCloud's own embedded players.
  "frame-src https://www.youtube-nocookie.com https://w.soundcloud.com",
  "media-src 'self' blob: http://127.0.0.1:*",
  // Tester problem reports go straight to the form service (free tier: browser only).
  "connect-src 'self' http://127.0.0.1:* https://api.web3forms.com",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const cspPlugin = (): Plugin => ({
  name: "dj-agent-csp",
  apply: "build",
  transformIndexHtml: (html) =>
    html.replace(
      "<head>",
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
    ),
});

// base: "./" so the built index.html works from a file:// URL inside Electron.
export default defineConfig({
  plugins: [react(), cspPlugin()],
  base: "./",
  // The app version (bumped by packaging/release.sh) — shown in the sidebar so a
  // bug report says which build it came from.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  server: { port: 5173, strictPort: true },
  build: { outDir: "dist", emptyOutDir: true },
});
