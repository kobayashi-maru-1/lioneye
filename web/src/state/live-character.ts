import { persistentAtom } from ".";
import type { Stats } from "../components/PobStats";
import { WEB_MODE, bridgeCharacters, bridgeLiveCharacter } from "../proto/web-mode";
import { atom } from "jotai";

/**
 * Your live character, found on poe.ninja and imported from pathofexile.com as PoB's own
 * import does (log-api/src/ggg-character.rs, then PoB): its PoB code, for Compare, the Live
 * view and Build health. Kept in sync by LiveCharacterSync.
 */
export interface LiveCharacter {
  /** poe.ninja's data version (0: poe.ninja didn't say): a change means read it again. */
  version: number;
  name: string;
  class: string;
  level: number;
  code: string;
  /** When poe.ninja last saw it change (UTC, ISO 8601); none since the import. */
  updated: string | null;
}

/** Your PoE account name ("Name#1234"), whose poe.ninja profile lists your characters. */
export const liveAccountAtom = persistentAtom<string | null>(
  "live-character-account",
  null,
  0,
);

/** A character on your poe.ninja profile, for Settings to pick from. */
export interface ListedCharacter {
  name: string;
  level: number;
  class: string;
  league: string;
  leagueUrl: string;
  /** The one you're playing now, as poe.ninja last saw. */
  current: boolean;
}

/** The characters on an account's public poe.ninja profile. */
export async function fetchLiveCharacters(account: string) {
  // lioneye.dev (step 1 prototype): pathofexile.com's list, through the exe's bridge.
  if (WEB_MODE) return bridgeCharacters(account);
  let response: Response;
  try {
    response = await fetch(
      `/api/ninja/characters?account=${encodeURIComponent(account)}`,
    );
  } catch {
    throw new Error("Lioneye not reached. Retry.");
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).trim();
    throw new Error(text ? `${text}.` : "Not loaded. Retry.");
  }
  return (await response.json()) as ListedCharacter[];
}

/** A listed character's poe.ninja page (what the live character follows). */
export function characterLink(account: string, character: ListedCharacter) {
  const name = account.trim().replace("#", "-");
  return `https://poe.ninja/poe1/profile/${name}/${character.leagueUrl}/character/${character.name}`;
}

/** Your character's poe.ninja page (Settings → Build → Live character). */
export const liveLinkAtom = persistentAtom<string | null>(
  "live-character-link",
  null,
  0,
);

/** The last character read for that link (shown at once on the next start). */
export const liveCharacterAtom = persistentAtom<LiveCharacter | null>(
  "live-character",
  null,
  0,
);

/**
 * When that character was last read in full (ms since 1970), kept across reloads: a page
 * load soon after doesn't read it again, and level-up reads keep their gap.
 */
export const liveReadAtAtom = persistentAtom<{ link: string; at: number } | null>(
  "live-character-read-at",
  null,
  0,
);

/** Reading it now, or why the last read failed. */
export const liveStatusAtom = atom<
  { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string }
>({ kind: "idle" });

/** Bumped to read the character again now (Refresh). */
export const liveRefreshAtom = atom(0);

/** PoB's numbers for the live character, for the Live view and Build health. */
export type LiveStats =
  | { code: string; state: "loading" }
  | { code: string; state: "ready"; stats: Stats }
  | { code: string; state: "error" };

export const liveStatsAtom = atom<LiveStats | null>(null);

/** What Build health checks: your live character, or the guide's loadout. */
export const healthSourceAtom = persistentAtom<"live" | "plan">(
  "health-source",
  "live",
  0,
);

async function ask<T>(path: string, link: string, extra = ""): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${path}?link=${encodeURIComponent(link)}${extra}`);
  } catch {
    throw new Error("Lioneye not reached. Retry.");
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).trim();
    throw new Error(text ? `${text}.` : "Not read. Retry.");
  }
  return response.json() as Promise<T>;
}

/**
 * Signed in to poe.ninja in Lioneye's poe.ninja window (log-api/src/ninja-window.rs):
 * then Lioneye can ask poe.ninja to re-read your character. Null until asked, or when it
 * couldn't tell.
 */
export const ninjaSignedInAtom = atom<boolean | null>(null);

/**
 * You've used Sign in at least once: only then is the poe.ninja window (a hidden
 * browser) started to check, so nobody who never signs in runs it.
 */
export const ninjaSignInUsedAtom = persistentAtom<boolean>(
  "ninja-sign-in-used",
  false,
  0,
);

/** Whether you're signed in to poe.ninja there (null: couldn't tell). */
export async function fetchNinjaSignedIn(): Promise<boolean | null> {
  try {
    const response = await fetch("/api/ninja/signed-in");
    if (!response.ok) return null;
    return ((await response.json()) as { signedIn: boolean | null }).signedIn;
  } catch {
    return null;
  }
}

/** Opens the poe.ninja window on its account page, to sign in. */
export async function openNinjaSignIn() {
  try {
    const response = await fetch("/api/ninja/sign-in", { method: "POST" });
    return response.ok;
  } catch {
    return false;
  }
}

/** Asks poe.ninja (signed in) to re-read the character now. */
export async function askNinjaRefresh(
  link: string,
): Promise<"asked" | "signed-out" | "too-soon" | "failed"> {
  try {
    const response = await fetch(
      `/api/ninja/refresh?link=${encodeURIComponent(link)}`,
      { method: "POST" },
    );
    if (!response.ok) return "failed";
    return ((await response.json()) as { result: "asked" }).result;
  } catch {
    return "failed";
  }
}

/** The character's current data version on poe.ninja. */
export async function fetchLiveVersion(link: string) {
  // lioneye.dev (step 1 prototype): poe.ninja's change check isn't used (it's behind bot
  // protection); level-ups and Refresh read the character.
  if (WEB_MODE) throw new Error("Not on the web yet.");
  return (await ask<{ version: number }>("/api/ninja/version", link)).version;
}

/**
 * The character as pathofexile.com has it now, made into a build by PoB.
 * `background`: nobody asked (a level-up, a change on poe.ninja); the exe keeps room under
 * pathofexile.com's limits for Refresh.
 */
export function fetchLiveCharacter(link: string, background = false) {
  // lioneye.dev (step 1 prototype): the exe's pathofexile.com answers, imported by the worker.
  if (WEB_MODE) return bridgeLiveCharacter(link, background);
  return ask<LiveCharacter>(
    "/api/ninja/character",
    link,
    background ? "&background=true" : "",
  );
}
