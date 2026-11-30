// Step 1 prototype (plans/web-app.md, "The engine view prototype"; thrown away in step 2):
// today's guide on lioneye.dev, with the exe's /api replaced where the site can serve it.
// - stats and Compare: the PoB worker (web/src/pob/engine.ts)
// - RePoE's base list and passive tree: fetched by the browser directly
// - poe.ninja's item lists (unique art): the Vercel function, with /signin-test.html's
//   Supabase session (same site, same storage)
// - GGG's trade lists and the game log's character: from the exe's bridge (next slice);
//   on a plain web page they're unavailable, and the guide falls back as it does offline.

import type { MainSkillPick } from "../state/main-skill";
import { PobEngine } from "../pob/engine";

/** The web build (lioneye.dev); the exe's build is `--mode desktop`. */
export const WEB_MODE = import.meta.env.MODE !== "desktop";

// --- Sign-in ------------------------------------------------------------------------

const SUPABASE_URL = "https://gkiowgmvrwprijoxrurt.supabase.co";
const SUPABASE_KEY = "sb_publishable_E7wvG4MGavymu5OOfGhy9w_2ibM8fLp";
// The pinned build /signin-test.html uses, so no package changes.
const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/+esm";

type Client = {
  auth: {
    getSession(): Promise<{ data: { session: { access_token: string } | null } }>;
  };
};
let client: Promise<Client> | undefined;

/** The signed-in member's access token (renewed by supabase-js), or null. */
async function accessToken(): Promise<string | null> {
  client ??= import(/* @vite-ignore */ SUPABASE_JS).then(
    (module: { createClient(url: string, key: string, options: object): Client }) =>
      module.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: "pkce" } }),
  );
  // A failed load (offline) is tried again next time, not kept.
  client.catch(() => (client = undefined));
  const { data } = await (await client).auth.getSession();
  return data.session?.access_token ?? null;
}

/** A page fetched through the Vercel function (api/fetch.ts). */
async function viaFunction(url: string): Promise<Response> {
  const token = await accessToken();
  if (!token) throw new Error("Not signed in");
  return fetch(`/api/fetch?url=${encodeURIComponent(url)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

// --- Game data (Gear panel, Tree panel) ---------------------------------------------

async function json(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** RePoE's tree as {"dexterity869": 13009, ...}, as the exe keeps it (log-api/src/web_data.rs). */
function passiveIds(tree: unknown): Record<string, number> {
  const passives = (tree as { passives?: Record<string, { id?: string; hash?: number }> })
    .passives;
  const ids: Record<string, number> = {};
  for (const passive of Object.values(passives ?? {})) {
    if (typeof passive.id === "string" && typeof passive.hash === "number") {
      ids[passive.id] = passive.hash;
    }
  }
  // Not RePoE's tree: fail (retried later), as the exe does.
  if (Object.keys(ids).length === 0) throw new Error("RePoE's tree unreadable");
  return ids;
}

/** What the exe's /api/data/<name> answers, from where the site can get it. */
export async function webData(
  name: string,
  params: Record<string, string> = {},
): Promise<unknown> {
  switch (name) {
    case "repoe-bases":
      return json(await fetch("https://repoe-fork.github.io/base_items.json"));
    case "repoe-passives":
      return passiveIds(
        await json(
          await fetch("https://repoe-fork.github.io/passive_skill_trees/Default.json"),
        ),
      );
    case "ninja": {
      const query = new URLSearchParams({
        league: params.league ?? "",
        type: params.type ?? "",
      });
      return json(
        await viaFunction(
          `https://poe.ninja/poe1/api/economy/stash/current/item/overview?${query}`,
        ),
      );
    }
    default:
      // GGG's trade lists come from the exe (its bridge, the next slice).
      throw new Error("Not on the web yet");
  }
}

// --- PoB ----------------------------------------------------------------------------

let engine: PobEngine | undefined;

function pickArgs(pick: MainSkillPick | null): unknown[] {
  return [
    pick?.id ?? null,
    pick?.label ?? null,
    pick?.group ?? null,
    pick?.skill ?? null,
    pick?.part ?? null,
    pick?.minion ?? null,
    pick?.minionSkill ?? null,
  ];
}

/** The worker's answer, or its error without the bridge's "[keep] " marker. */
async function worker(
  fn: "host_stats" | "host_compare",
  args: unknown[],
  signal: AbortSignal,
): Promise<unknown> {
  engine ??= new PobEngine();
  const answer = engine
    .call(fn, args, signal)
    .catch((err: unknown) => {
      // One line, as the exe gives it (log-api/src/pob.rs message()).
      const message = err instanceof Error ? err.message : String(err);
      const first =
        message
          .split("\n")
          .map((line) => line.trim())
          .find((line) => line !== "") ?? "PoB failed";
      throw new Error(first.replace(/^\[keep\] /, "").replace(/^runtime error: /, ""));
    })
    .then((answer) => JSON.parse(answer.json) as unknown);
  // A call can't be stopped once PoB runs it; an aborted one's answer is dropped.
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** The stats answer for a loadout (the exe's /api/pob/stats). */
export function workerStats(
  xml: string,
  loadout: string | null,
  pick: MainSkillPick | null,
  signal: AbortSignal,
) {
  return worker("host_stats", [xml, loadout, ...pickArgs(pick)], signal);
}

/** Compare's answer for one build (the exe's /api/pob/compare). */
export function workerCompare(
  xml: string,
  loadout: string | null,
  pick: MainSkillPick | null,
  full: boolean,
  signal: AbortSignal,
) {
  return worker("host_compare", [xml, loadout, full, ...pickArgs(pick)], signal);
}
