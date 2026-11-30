import { characterLogAtom } from "../../state/character";
import {
  type ListedCharacter,
  type LiveCharacter,
  characterLink,
  fetchLiveCharacter,
  fetchLiveCharacters,
  fetchLiveVersion,
  liveAccountAtom,
  liveCharacterAtom,
  liveLinkAtom,
  liveReadAtAtom,
  liveRefreshAtom,
  liveStatsAtom,
  liveStatusAtom,
} from "../../state/live-character";
import { liveViewAtom } from "../../state/live-view";
import { pobCodeToXml } from "../../state/pob/process";
import { formStyles } from "../../styles";
import { PanelSelect } from "../PanelSelect";
import { SettingRow } from "../SettingsCard";
import { fetchBuildStats } from "../PobStats";
import styles from "./styles.module.css";
import classNames from "classnames";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useRef, useState } from "react";

/** How often poe.ninja is asked whether the character changed. */
const CHECK_EVERY = 3 * 60 * 1000;
/**
 * Level-ups read the character again at most this often (each read is three
 * pathofexile.com pages, log-api/src/ggg-character.rs); one inside the gap waits for it.
 */
const LEVEL_UP_GAP = 5 * 60 * 1000;
/** A change on poe.ninja reads the character only this long after the last read. */
const CHANGE_GAP = 10 * 60 * 1000;
/**
 * A page load reads the character only this long after the last read; sooner, the saved
 * one is shown (a reload, a restart, the engine view coming back after a crash or deploy).
 * Refresh always reads.
 */
const LOAD_GAP = 10 * 60 * 1000;

/**
 * Keeps your live character current: reads it (from pathofexile.com, as PoB's import
 * does) when the link is set, Refresh is pressed or you level up, checks poe.ninja's
 * version every few minutes (reading it again only when it changed), and has PoB
 * calculate it when its code changes. Mounted with the app. Renders nothing.
 */
export function LiveCharacterSync() {
  const link = useAtomValue(liveLinkAtom);
  const [live, setLive] = useAtom(liveCharacterAtom);
  const setStatus = useSetAtom(liveStatusAtom);
  const refresh = useAtomValue(liveRefreshAtom);
  const log = useAtomValue(characterLogAtom);
  // Level-ups of the followed character only (not an alt the log is following).
  const level =
    log !== null &&
    live !== null &&
    log.name.toLowerCase() === live.name.toLowerCase()
      ? log.level
      : null;
  const setStats = useSetAtom(liveStatsAtom);
  const setLiveView = useSetAtom(liveViewAtom);

  // The newest answer only: a slow older read never replaces a newer one.
  const latest = useRef(0);
  const version = useRef<number | null>(live?.version ?? null);
  version.current = live?.version ?? null;
  // A full read (new link, Refresh) under way: background checks wait for the next turn,
  // so they never drop its answer (and leave "Reading…" showing).
  const reading = useRef(false);
  // The first read of this session has answered (or failed): PoB waits for it, so a
  // stale saved code isn't calculated just before the fresh one.
  const [settled, setSettled] = useState(false);

  // The character followed now: a check scheduled for another one (picked before, or
  // cleared since) never reads it back.
  const linkNow = useRef(link);
  linkNow.current = link;

  // When the character was last read in full (level-ups wait LEVEL_UP_GAP after it), kept
  // across reloads.
  const [savedReadAt, setReadAt] = useAtom(liveReadAtAtom);
  // A time ahead of the clock (it was set back) counts as none.
  const readAt = savedReadAt !== null && savedReadAt.at <= Date.now() ? savedReadAt : null;
  const lastRead = useRef(readAt !== null && readAt.link === link ? readAt.at : 0);

  /**
   * `quiet`: a background read (a level-up, a change on poe.ninja): a failure leaves the
   * last character and no error, and the exe keeps room under pathofexile.com's limits
   * for Refresh.
   */
  const read = async (
    target: string,
    onlyIfChanged: boolean,
    quiet = onlyIfChanged,
  ) => {
    if (target !== linkNow.current) return;
    if (quiet && reading.current) return;
    const id = ++latest.current;
    if (!onlyIfChanged) reading.current = true;
    try {
      if (onlyIfChanged) {
        const now = await fetchLiveVersion(target);
        if (id !== latest.current || now === version.current) return;
        // Read recently (a level-up, Refresh): poe.ninja just caught up with that.
        if (Date.now() - lastRead.current < CHANGE_GAP) return;
        // A full read now: a level-up read waits for it rather than running alongside.
        reading.current = true;
      }
      lastRead.current = Date.now();
      setStatus({ kind: "loading" });
      const character = await fetchLiveCharacter(target, quiet);
      if (id !== latest.current || target !== linkNow.current) return;
      setReadAt({ link: target, at: lastRead.current });
      // poe.ninja didn't say (0): keep the version known, so the next check isn't a change.
      setLive(
        character.version === 0 && version.current !== null
          ? { ...character, version: version.current }
          : character,
      );
      setStatus({ kind: "idle" });
    } catch (error) {
      if (id !== latest.current) return;
      // A background read that fails stays quiet; the last character stays.
      setStatus(
        quiet
          ? { kind: "idle" }
          : {
              kind: "error",
              message:
                error instanceof Error ? error.message : "Not read. Retry.",
            },
      );
    } finally {
      if (id === latest.current) {
        reading.current = false;
        setSettled(true);
      }
    }
  };

  // A new link (or Refresh): read it now.
  const shownLink = useRef<string | null>(link);
  // Refresh's count when the page loaded: until it changes, a load may skip the read.
  const loadRefresh = useRef(refresh);
  useEffect(() => {
    if (link === null) {
      latest.current++;
      reading.current = false;
      // No character to show: the guide shows the plan (a later one doesn't open in it).
      setLiveView(false);
      setLive(null);
      setStatus({ kind: "idle" });
      setSettled(true);
      shownLink.current = null;
      return;
    }
    const changed = shownLink.current !== link;
    shownLink.current = link;
    // The page just loaded (no Refresh since) with this character read recently: show the
    // saved one. Same answer if the effect runs twice (React's dev mode).
    if (
      refresh === loadRefresh.current &&
      !changed &&
      live !== null &&
      readAt?.link === link &&
      Date.now() - readAt.at < LOAD_GAP
    ) {
      setSettled(true);
      return;
    }
    if (changed) setLive(null);
    read(link, false);
  }, [link, refresh]);

  // Every few minutes, while a link is set.
  useEffect(() => {
    if (link === null) return;
    const timer = window.setInterval(() => read(link, true), CHECK_EVERY);
    return () => window.clearInterval(timer);
  }, [link]);

  // After a level-up: read it again, at most every LEVEL_UP_GAP; a level-up inside the
  // gap waits for its end, so the last of a quick run of level-ups is still read.
  const lastLevel = useRef(level);
  const levelTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const before = lastLevel.current;
    lastLevel.current = level;
    if (link === null || level === null || before === null || level <= before)
      return;
    // Checks the gap again when it fires: a Refresh in the meantime moves it.
    const readWhenDue = () => {
      const wait = lastRead.current + LEVEL_UP_GAP - Date.now();
      if (wait > 0) levelTimer.current = window.setTimeout(readWhenDue, wait);
      else read(link, false, true);
    };
    window.clearTimeout(levelTimer.current);
    readWhenDue();
  }, [level, link]);
  useEffect(() => () => window.clearTimeout(levelTimer.current), []);

  // PoB's numbers, whenever the code changes (once the session's first read settled).
  const code = live?.code ?? null;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (code === null) {
      setStats(null);
      return;
    }
    if (!settled) return;
    let xml: string;
    try {
      xml = pobCodeToXml(code);
    } catch {
      setStats({ code, state: "error" });
      return;
    }
    const controller = new AbortController();
    setStats({ code, state: "loading" });
    fetchBuildStats(xml, controller.signal)
      .then((stats) => setStats({ code, state: "ready", stats }))
      .catch(() => {
        if (!controller.signal.aborted) setStats({ code, state: "error" });
      });
    return () => controller.abort();
  }, [code, attempt, settled]);
  // Refresh also retries PoB after it failed (not on start, and not for a good answer).
  const stats = useAtomValue(liveStatsAtom);
  const failed = useRef(false);
  failed.current = stats?.state === "error";
  const retriedFor = useRef(refresh);
  useEffect(() => {
    if (retriedFor.current === refresh) return;
    retriedFor.current = refresh;
    if (failed.current) setAttempt((n) => n + 1);
  }, [refresh]);

  return null;
}

/** "KobayashiSRS · Level 27 Witch" */
export function liveSummary(live: LiveCharacter) {
  return `${live.name} · Level ${live.level} ${live.class}`.trim();
}

/** "KobayashiSRS · 27 Witch · Allflame" */
function listedLabel(character: ListedCharacter) {
  return `${character.name} · ${character.level} ${character.class} · ${character.league}`;
}

/**
 * Settings → Build → Character (the rows; the card is Settings'): your PoE account (its poe.ninja profile must be public), the
 * characters poe.ninja lists for it, and the one Compare and Build health use (Live
 * character), with Refresh.
 */
export function LiveCharacterForm() {
  const [account, setAccount] = useAtom(liveAccountAtom);
  const [link, setLink] = useAtom(liveLinkAtom);
  const live = useAtomValue(liveCharacterAtom);
  const status = useAtomValue(liveStatusAtom);
  const setRefresh = useSetAtom(liveRefreshAtom);
  const [draft, setDraft] = useState(account ?? "");
  // The list with the account it was loaded for (links are built from that account).
  const [loaded, setLoaded] = useState<{
    account: string;
    list: ListedCharacter[];
  } | null>(null);
  const list = loaded?.list ?? null;
  const [listError, setListError] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const asked = useRef(0);

  /** Loads `name`'s characters; the account is saved once they load. */
  const load = async (name: string) => {
    const id = ++asked.current;
    setListing(true);
    setListError(null);
    // Never another account's characters under this one.
    setLoaded(null);
    try {
      const found = await fetchLiveCharacters(name);
      if (id !== asked.current) return;
      setLoaded({ account: name, list: found });
      setAccount(name);
      if (found.length === 0) setListError("No characters");
    } catch (error) {
      if (id !== asked.current) return;
      setListError(
        error instanceof Error ? error.message : "Not loaded. Retry.",
      );
    } finally {
      if (id === asked.current) setListing(false);
    }
  };

  // The saved account's characters, when Settings opens.
  useEffect(() => {
    if (account) load(account);
  }, []);

  const submit = () => {
    const name = draft.trim();
    if (name === "") {
      asked.current++;
      setAccount(null);
      setLoaded(null);
      setListError(null);
      setListing(false);
      setLink(null);
      return;
    }
    load(name);
  };

  // The followed character in the list (by its page), else none picked.
  const chosen = loaded
    ? loaded.list.findIndex(
        (character) => characterLink(loaded.account, character) === link,
      )
    : -1;
  const options = ["None", ...(list ?? []).map(listedLabel)];

  const note =
    status.kind === "loading"
      ? "Reading…"
      : status.kind === "error"
        ? status.message
        : live
          ? liveSummary(live)
          : link
            ? "Not read"
            : null;

  return (
    <>
      <SettingRow label="PoE account" htmlFor="live-account">
        <div className={classNames(styles.line)}>
          <input
            id="live-account"
            className={classNames(formStyles.formInput, styles.link)}
            spellCheck={false}
            placeholder="Name#1234"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit();
            }}
          />
          <button
            className={classNames(formStyles.formButton)}
            disabled={listing || (draft.trim() === "" && account === null)}
            onClick={submit}
          >
            {/* Emptied: the button forgets the account and stops following. */}
            {listing ? "Loading…" : draft.trim() === "" ? "Clear" : "Load"}
          </button>
        </div>
        {listError && (
          <div className={classNames(styles.note, styles.error)} role="alert">
            {listError}
          </div>
        )}
      </SettingRow>
      {(list !== null || link !== null) && (
        <SettingRow label="Live character">
          <div className={classNames(styles.line)}>
            {loaded !== null ? (
              <PanelSelect
                label="Live character"
                options={options}
                value={link === null ? 0 : chosen >= 0 ? chosen + 1 : -1}
                placeholder={live?.name ?? "Pick character"}
                onChange={(i) =>
                  setLink(
                    i === 0
                      ? null
                      : characterLink(loaded.account, loaded.list[i - 1]),
                  )
                }
              />
            ) : (
              <span>{live?.name ?? "Not read"}</span>
            )}
            <button
              className={classNames(formStyles.formButton)}
              disabled={link === null || status.kind === "loading"}
              onClick={() => setRefresh((n) => n + 1)}
            >
              Refresh
            </button>
          </div>
          {note && link !== null && (
            <div
              className={classNames(styles.note, {
                [styles.error]: status.kind === "error",
              })}
              role={status.kind === "error" ? "alert" : undefined}
            >
              {note}
            </div>
          )}
        </SettingRow>
      )}
    </>
  );
}
