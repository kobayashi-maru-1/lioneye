import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";
import { dropWebOnly } from "./vite-web-only.ts";

// This build's id: the engine view (step 1 prototype, web/src/proto/engine-bridge.ts)
// compares it with the deployed /version.json and reloads itself when they differ.
const BUILD = `${process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "local"}-${Date.now()}`;

/** /version.json, with this build's id (the web build only). */
function versionFile(): Plugin {
  return {
    name: "lioneye-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD }) });
    },
  };
}

// https://vitejs.dev/config/
// Builds the copy that lioneye.exe serves, from the root: the guide (index.html) and the
// in-game bar (overlay.html). No service worker, so a new exe always shows its own UI.
// The web build (not --mode desktop) adds the step 1 PoB worker test page (pob-test.html);
// the desktop build drops the files only lioneye.dev serves (vite-web-only.ts).
export default defineConfig(({ mode }) => ({
  base: "/",
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        overlay: "overlay.html",
        ...(mode === "desktop" ? {} : { pobTest: "pob-test.html" }),
      },
    },
  },
  // The PoB worker is a module worker: it imports the runtime from /pob/runtime/ at run time.
  worker: { format: "es" },
  define: { __LIONEYE_BUILD__: JSON.stringify(BUILD) },
  // This PC only: through the proxy, another device would reach the exe as if it were the
  // guide on this PC (the PoB file requests trust that).
  server: {
    proxy: {
      // `npm run dev` talks to a running exe for auto-progress and PoB stats
      "/ws": { target: "ws://127.0.0.1:6754", ws: true },
      "/api": { target: "http://127.0.0.1:6754" },
    },
  },
  plugins: [react(), ...(mode === "desktop" ? [dropWebOnly()] : [versionFile()])],
}));
