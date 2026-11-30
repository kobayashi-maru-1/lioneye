import { rmSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

// Files in public/ that only lioneye.dev serves (the step 1 prototype): the PoB runtime and
// pack, the test pages, and the public home, privacy and terms pages. Vite copies all of
// public/ into every build, so the exe's and the Atlas planner's builds remove them after.
const WEB_ONLY = ["pob", "fetch-test.html", "signin-test.html", "live-test.html", "link-test.html", "home.html", "privacy.html", "terms.html"];

export function dropWebOnly(): Plugin {
  let outDir = "";
  return {
    name: "lioneye-drop-web-only",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const name of WEB_ONLY) rmSync(resolve(outDir, name), { recursive: true, force: true });
    },
  };
}
