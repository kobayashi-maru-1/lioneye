// Step 1 prototype (plans/web-app.md, "The engine view prototype"; thrown away in step 2):
// today's guide on lioneye.dev, with the exe's /api replaced where the site can serve it.
// - stats and Compare: the PoB worker (web/src/pob/engine.ts)
// - RePoE's base list and passive tree: fetched by the browser directly
// - poe.ninja's item lists (unique art): the Vercel function, with /signin-test.html's
//   Supabase session (same site, same storage)
// - GGG's trade lists, the game log's character and your live character: in the engine
//   view, from the exe over its bridge (engine-bridge.ts bridgeRequest), with PoB's
//   character import run in the worker; on a plain web page they're unavailable, and the
//   guide falls back as it does offline.

import type { CharacterLog } from "../state/character";
import type { ListedCharacter, LiveCharacter } from "../state/live-character";
import type { MainSkillPick } from "../state/main-skill";
import { xmlToPobCode } from "../state/pob/file";
import { PobEngine } from "../pob/engine";
import { type BridgeAnswer, ENGINE_VIEW, bridgeRequest } from "./engine-bridge";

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
    case "trade-leagues":
    case "trade-stats":
    case "trade-items":
      // GGG's trade lists: from the exe, in the engine view only.
      if (!ENGINE_VIEW) throw new Error("Not on the web yet");
      return JSON.parse(answered(await bridgeRequest("data", { name })));
    default:
      throw new Error("Not on the web yet");
  }
}

// --- The exe's answers (engine view) ------------------------------------------------

/** The answer's body, or its message as an error (the guide adds the closing period). */
function answered(answer: BridgeAnswer): string {
  if (answer.status === 200) return answer.body;
  throw new Error(answer.body ? `${answer.body.replace(/\.$/, "")}.` : "Not read. Retry.");
}

/** The character read back from the game's log (the exe's /api/character); null without one. */
export async function bridgeCharacterLog(name: string | null): Promise<CharacterLog | null> {
  if (!ENGINE_VIEW) return null;
  return JSON.parse(answered(await bridgeRequest("character", { name: name ?? "" }))) as
    | CharacterLog
    | null;
}

/** pathofexile.com's get-characters entry, as far as the guide reads it. */
type GggListed = {
  name?: unknown;
  level?: unknown;
  class?: unknown;
  league?: unknown;
  lastActive?: unknown;
};

/** The account's characters on pathofexile.com, for Settings to pick from. */
export async function bridgeCharacters(account: string): Promise<ListedCharacter[]> {
  if (!ENGINE_VIEW) throw new Error("Not on the web yet.");
  const list = JSON.parse(answered(await bridgeRequest("ggg-characters", { account }))) as GggListed[];
  return list
    .filter((c) => typeof c.name === "string")
    .map((c) => {
      const league = typeof c.league === "string" ? c.league : "";
      return {
        name: c.name as string,
        level: typeof c.level === "number" ? c.level : 0,
        class: typeof c.class === "string" ? c.class : "",
        league,
        // Only for the character's link (characterLink); the account and name are what's read.
        leagueUrl: encodeURIComponent(league.toLowerCase().replace(/\s+/g, "-") || "league"),
        current: c.lastActive === true,
      };
    });
}

/** The build each character was last imported as (this page load), imported over next time. */
const imported = new Map<string, string>();

/**
 * Your live character (the exe's /api/ninja/character): pathofexile.com's answers from the
 * exe, made into a build by PoB's own import code in the worker (pob-host.lua host_import).
 * No poe.ninja version: level-ups and Refresh read it.
 */
export async function bridgeLiveCharacter(link: string, background: boolean): Promise<LiveCharacter> {
  if (!ENGINE_VIEW) throw new Error("Not on the web yet.");
  const match = /\/profile\/([^/]+)\/[^/]+\/character\/([^/?#]+)/.exec(link);
  let account: string;
  let name: string;
  try {
    if (!match) throw new Error();
    account = decodeURIComponent(match[1]);
    name = decodeURIComponent(match[2]);
  } catch {
    throw new Error("Character link invalid. Pick again.");
  }
  // As long as the exe allows: pathofexile.com's three pages, at their limits' pace.
  const answer = await bridgeRequest("ggg-character", { account, name, background }, 200_000);
  const read = JSON.parse(answered(answer)) as {
    entry: string;
    items: string;
    passives: string;
    name: string;
    class: string;
    level: number;
  };
  const key = `${account}/${read.name}`.toLowerCase();
  engine ??= new PobEngine();
  const xml = await engine
    .call("host_import", [read.entry, read.items, read.passives, imported.get(key) ?? null])
    .then((reply) => reply.json, clean);
  imported.set(key, xml);
  return {
    version: 0,
    name: read.name,
    class: read.class,
    level: read.level,
    code: xmlToPobCode(xml),
    updated: null,
  };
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

/** A worker error as the exe gives it: one line, without the bridge's "[keep] " marker. */
function clean(err: unknown): never {
  // As log-api/src/pob.rs message() does.
  const message = err instanceof Error ? err.message : String(err);
  const first =
    message
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? "PoB failed";
  throw new Error(first.replace(/^\[keep\] /, "").replace(/^runtime error: /, ""));
}

/** The worker's answer, or its error cleaned. */
async function worker(
  fn: "host_stats" | "host_compare",
  args: unknown[],
  signal: AbortSignal,
): Promise<unknown> {
  engine ??= new PobEngine();
  const answer = engine
    .call(fn, args, signal)
    .catch(clean)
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
