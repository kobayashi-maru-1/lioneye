// Step 1 prototype (plans/web-app.md, "The engine view prototype": the test message that
// loads a build code). The test exe (`--engine-setup <file>`, log-api/src/engine-view.rs)
// sends "proto-setup:{code, resetCampaign}" when the engine view connects; engine-bridge.ts
// hands it here. The build is loaded when it isn't already (as Import code does), and the
// campaign is reset once per setup (as Reset campaign does), so a replayed log
// (tools/replay-log) drives a levelling character. Renders nothing; does nothing elsewhere.

import { loadBuildAtom, pobAtom, resetCampaignAtom } from "../state/pob";
import { protoStartAtAreaAtom } from "../state/route";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect } from "react";

/** `startArea`: after the reset, the campaign waits just before this zone ("1_2_1"). */
type Setup = { code?: string; resetCampaign?: boolean; startArea?: string };

const APPLIED = "proto-setup-applied";

declare global {
  interface Window {
    __lioneyeProtoSetup?: string;
  }
}

export function ProtoSetup() {
  const code = useAtomValue(pobAtom);
  const loadBuild = useSetAtom(loadBuildAtom);
  const resetCampaign = useSetAtom(resetCampaignAtom);
  const startAt = useSetAtom(protoStartAtAreaAtom);

  useEffect(() => {
    const apply = (json: string | undefined) => {
      if (!json) return;
      let setup: Setup;
      try {
        setup = JSON.parse(json) as Setup;
        // The exe sends the setup file as `code`: a PoB code, or JSON {code, startArea}.
        if (setup.code?.trim().startsWith("{")) {
          const file = JSON.parse(setup.code) as Setup;
          setup = { ...setup, code: file.code, startArea: file.startArea };
        }
      } catch {
        return;
      }
      if (setup.code && setup.code.trim() !== (code ?? "").trim()) {
        loadBuild(setup.code.trim(), null);
      }
      // Once per setup: a reconnect or reload doesn't reset the campaign again.
      let applied: string | null = null;
      try {
        applied = localStorage.getItem(APPLIED);
      } catch {
        applied = null;
      }
      if (setup.resetCampaign && applied !== json) {
        resetCampaign();
        if (setup.startArea) void startAt(setup.startArea);
        try {
          localStorage.setItem(APPLIED, json);
        } catch {
          // Storage blocked: it resets again next time, which is harmless here.
        }
      }
    };
    apply(window.__lioneyeProtoSetup);
    const onSetup = (event: Event) => apply((event as CustomEvent<string>).detail);
    window.addEventListener("lioneye-proto-setup", onSetup);
    return () => window.removeEventListener("lioneye-proto-setup", onSetup);
  }, [code]);

  return null;
}
