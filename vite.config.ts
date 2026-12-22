// Builds the browser side (web/) into static/, which app.py serves. `npm run dev` runs a live-reloading dev
// server on port 5173 that passes /api and /media through to the real Showstopper on port 8080.
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  publicDir: "public",          // not-yet-converted scripts and styles, copied to static/ unchanged
  build: {
    outDir: "../static",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: true,
  },
  server: {
    port: 5173,
    host: true,
    // changeOrigin off (the short form turns it on): the app refuses changes whose page (Origin) isn't the address
    // they were sent to (Host), so Host must stay this dev server's address, as the page's Origin is
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: false },
      "/media": { target: "http://127.0.0.1:8080", changeOrigin: false },
    },
  },
});
