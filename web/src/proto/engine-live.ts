// Step 1 prototype (plans/web-app.md section 4, "Live channels", and section 7,
// "Presence"; thrown away in step 2): the engine view on its member's private live
// channel, "user:<account id>" (supabase/migrations/20261130-live-channels.sql).
// - Joined while signed in, left on sign-out; announces itself in presence (its device id
//   and build).
// - Stays joined across token renewals: supabase-js sends the current token on the open
//   channel with every heartbeat (Realtime's worker heartbeat, engine-auth.ts).
// - Made again 5 seconds after Realtime closes it (an expired token: supabase-js never joins
//   a closed channel again), or when it isn't joined for a minute (doubling to 10 minutes).
// - Left at once on sign-out; a session that's only missing from a read is left after 3
//   checks in a row.
// - Its presence also carries the exe's current token for lioneye:// links
//   (log-api/src/pc-links.rs), announced again each time the exe makes a new one;
//   /link-test.html builds its links from it.
// - Test messages from /live-test.html ("test" broadcasts) are logged in the exe's log with
//   their delay and answered with an "ack" broadcast.

import { bridgeLog, currentLinkToken } from "./engine-bridge";
import type { Channel, Client } from "./engine-auth";

const DEVICE_KEY = "lioneye-device-id";
const CHECK_MS = 30_000;
/** A channel that isn't joined this long is made again (doubling up to RETRY_MAX_MS). */
const STUCK_MS = 60_000;
const RETRY_MAX_MS = 10 * 60_000;
const STATUS_MS = 15 * 60_000;

/** A closed channel (Realtime ended it, e.g. on an expired token) is made again this soon. */
const CLOSED_RETRY_MS = 5_000;
/** Checks in a row without a session before the channel is left (a failed read isn't a sign-out). */
const MISSING_CHECKS = 3;

type Joined = {
  account: string;
  channel: Channel;
  /** When the channel was last joined or left joined; null while joined. */
  notJoinedSince: number | null;
  /** Realtime closed it: supabase-js never joins it again. */
  closed: boolean;
  joins: number;
};

let current: Joined | null = null;
let failures = 0;
let missing = 0;
let client: Client | undefined;
let tests = 0;
let lastPresence = "";
/** Runs one change at a time (join, leave, check). */
let queue: Promise<void> = Promise.resolve();

function run(step: () => Promise<void>) {
  queue = queue.then(step).catch((error) => bridgeLog(`live: ${String(error)}`));
  return queue;
}

let device: string | undefined;

/** This PC's id, kept across reloads and sign-outs (saved-state.ts keeps it). */
function deviceId(): string {
  if (device) return device;
  try {
    device = localStorage.getItem(DEVICE_KEY) ?? undefined;
    if (!device) {
      device = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, device);
    }
  } catch {
    device ??= crypto.randomUUID();
  }
  return device;
}

const short = (id: string) => id.slice(0, 8);

async function join(sb: Client, account: string) {
  // supabase-js joins with the last token it had, which is the public key until it's set:
  // a private channel needs the member's.
  await sb.realtime.setAuth();
  const channel = sb.channel(`user:${account}`, {
    config: { private: true, presence: { key: deviceId() } },
  });
  const entry: Joined = { account, channel, notJoinedSince: Date.now(), closed: false, joins: 0 };
  current = entry;
  channel
    .on("broadcast", { event: "test" }, ({ payload }) => onTest(channel, payload))
    .on("presence", { event: "sync" }, () => onPresence(channel))
    .subscribe((status, error) => {
      if (current !== entry) return;
      if (status === "SUBSCRIBED") {
        entry.joins += 1;
        entry.notJoinedSince = null;
        failures = 0;
        bridgeLog(`live: joined${entry.joins > 1 ? ` again (${entry.joins})` : ""}`);
        // Presence is per connection: announced again on every join.
        announce(channel);
      } else {
        entry.notJoinedSince ??= Date.now();
        bridgeLog(`live: ${status}${error ? ` (${error.message})` : ""}`);
        if (status === "CLOSED" && !entry.closed) {
          entry.closed = true;
          setTimeout(() => client && void syncLive(client), CLOSED_RETRY_MS);
        }
      }
    });
}

/** This engine view in the channel's presence: its device, build and link token. */
function announce(channel: Channel) {
  void channel
    .track({ device: deviceId(), build: __LIONEYE_BUILD__, link: currentLinkToken(), at: new Date().toISOString() })
    .then((answer) => answer !== "ok" && bridgeLog(`live: presence not announced (${answer})`))
    .catch((error) => bridgeLog(`live: presence not announced (${String(error)})`));
}

/** A new link token: announced at once while joined (a join announces it otherwise). */
window.addEventListener("lioneye-link-token", () => {
  if (current && !current.notJoinedSince) {
    announce(current.channel);
    bridgeLog("live: new link token announced");
  }
});

async function leave(sb: Client, why: string) {
  if (!current) return;
  const { channel } = current;
  current = null;
  lastPresence = "";
  bridgeLog(`live: left (${why})`);
  await sb.removeChannel(channel);
}

/** Joins or leaves to match the session, and makes a stuck or closed channel again. */
async function sync(sb: Client, signedOut: boolean) {
  const { data } = await sb.auth.getSession();
  const account = data.session?.user?.id ?? null;
  if (current && !account && !signedOut && ++missing < MISSING_CHECKS) return;
  if (account) missing = 0;
  if (current && current.account !== account) {
    await leave(sb, account ? "account changed" : "signed out");
    failures = 0;
    missing = 0;
  }
  if (current?.closed) {
    await leave(sb, "closed by Realtime");
  } else if (current?.notJoinedSince) {
    const waited = Date.now() - current.notJoinedSince;
    if (waited > Math.min(STUCK_MS * 2 ** failures, RETRY_MAX_MS)) {
      failures += 1;
      await leave(sb, `not joined for ${Math.round(waited / 1000)}s`);
    }
  }
  if (account && !current) await join(sb, account);
}

function onTest(channel: Channel, payload: unknown) {
  const { run: from, seq, sent } = (payload ?? {}) as { run?: unknown; seq?: unknown; sent?: unknown };
  if (typeof from !== "string" || !/^[a-z0-9]{1,12}$/.test(from)) return;
  if (!Number.isSafeInteger(seq) || typeof sent !== "number") return;
  const delay = Date.now() - sent;
  tests += 1;
  bridgeLog(`live: test ${from}#${seq} after ${delay}ms`);
  void channel.send({ type: "broadcast", event: "ack", payload: { run: from, seq, device: deviceId(), delay } });
}

function onPresence(channel: Channel) {
  const views = Object.values(channel.presenceState())
    .flat()
    .map((meta) => `${short(String(meta.device ?? "?"))} ${String(meta.build ?? "?").slice(0, 12)}`)
    .sort();
  const summary = `${views.length} engine view${views.length === 1 ? "" : "s"}: ${views.join(", ") || "none"}`;
  if (summary === lastPresence) return;
  lastPresence = summary;
  bridgeLog(`live: presence ${summary}`);
}

/** Starts following the session (engine-auth.ts calls it once its client is ready). */
export function startLive(sb: Client) {
  client = sb;
  bridgeLog(`live: device ${short(deviceId())}`);
  setInterval(() => void syncLive(sb), CHECK_MS);
  setInterval(() => {
    const state = !current
      ? "not on a channel"
      : current.notJoinedSince
        ? `not joined for ${Math.round((Date.now() - current.notJoinedSince) / 1000)}s`
        : `joined (${current.joins} join${current.joins === 1 ? "" : "s"})`;
    bridgeLog(`live: ${state}, ${tests} test${tests === 1 ? "" : "s"} received`);
  }, STATUS_MS);
  return syncLive(sb);
}

/** Matches the channel to the session now; `signedOut` leaves at once without a session. */
export function syncLive(sb: Client, signedOut = false) {
  return run(() => sync(sb, signedOut));
}
