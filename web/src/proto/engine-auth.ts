// Step 1 prototype (plans/web-app.md section 4, "How the exe signs in", and section 7,
// "Sign-in renewal"; thrown away in step 2): the site's Supabase client, and in the engine
// view the session the exe handed over.
// - Anywhere: the client the prototype uses for the Vercel function's token (web-mode.ts),
//   with its session in this browser's storage (signin-test.html signs in).
// - In the engine view (the exe's hidden WebView2): the client's session storage is the
//   exe's (DPAPI, never the page's own storage). The exe signs in through your browser
//   (log-api/src/engine-auth.rs), writes the session there and sends "auth-stored"; the
//   client owns it from then on, renews it itself while hidden (supabase-js stops when a
//   page looks hidden) and logs each renewal in the exe's log. "auth-sign-out" ends it
//   (Supabase revokes it on the server).
// - The engine view's live channel is engine-live.ts.

import { ENGINE_VIEW, bridgeLog, bridgeRequest } from "./engine-bridge";
import { startLive, syncLive } from "./engine-live";

const SUPABASE_URL = "https://gkiowgmvrwprijoxrurt.supabase.co";
const SUPABASE_KEY = "sb_publishable_E7wvG4MGavymu5OOfGhy9w_2ibM8fLp";
// The pinned build /signin-test.html uses, so no package changes.
const SUPABASE_JS = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/+esm";

/** How long a session write waits for the exe (across reconnects). */
const STORE_WAIT_MS = 10 * 60 * 1000;

type Session = { access_token: string; refresh_token: string; expires_at?: number; user?: { id: string } };

/** The parts of supabase-js's channel the prototype uses (realtime-js 2.11.2). */
export type Channel = {
  on(
    type: "broadcast" | "presence",
    filter: { event: string },
    callback: (message: { payload?: unknown }) => void,
  ): Channel;
  subscribe(callback: (status: string, error?: Error) => void): Channel;
  track(payload: Record<string, unknown>): Promise<string>;
  send(message: { type: "broadcast"; event: string; payload: Record<string, unknown> }): Promise<string>;
  presenceState(): Record<string, Array<Record<string, unknown>>>;
};

type Realtime = {
  setAuth(token?: string | null): Promise<void>;
  connect(): void;
  conn: unknown;
  workerRef?: Worker;
};

export type Client = {
  channel(name: string, options: { config: Record<string, unknown> }): Channel;
  removeChannel(channel: Channel): Promise<string>;
  realtime: Realtime;
  auth: {
    getSession(): Promise<{ data: { session: Session | null } }>;
    setSession(tokens: { access_token: string; refresh_token: string }): Promise<{
      data: { session: Session | null };
      error: { message: string } | null;
    }>;
    signOut(options: { scope: "local" }): Promise<{ error: { message: string } | null }>;
    startAutoRefresh(): Promise<void>;
    onAuthStateChange(callback: (event: string, session: Session | null) => void): unknown;
  };
  rpc(fn: string): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/**
 * What the exe's store last answered or took, per key. supabase-js reads the session on
 * every Realtime heartbeat; the exe only changes it when it signs in ("auth-stored" empties
 * this first).
 */
const stored = new Map<string, string | null>();
/** Counts changes to `stored`, so a read answered after one isn't kept. */
let storedChanges = 0;

function forgetStored() {
  stored.clear();
  storedChanges += 1;
}

/** The engine view's session storage: the exe keeps it (auth-get, -set, -remove). */
const bridgeStorage = {
  async getItem(key: string): Promise<string | null> {
    if (stored.has(key)) return stored.get(key)!;
    const changes = storedChanges;
    try {
      const answer = await bridgeRequest("auth-get", { key });
      if (answer.status !== 200) return null;
      const value = JSON.parse(answer.body) as string | null;
      if (changes === storedChanges) stored.set(key, value);
      return value;
    } catch {
      // The exe not reached: no session for now (nothing is deleted).
      return null;
    }
  },
  // A renewed session replaces a refresh token that's then spent: a write is never dropped
  // (sent again to the exe's next session, in order) and a failed one is an error.
  // The page's own copy is kept even when the exe's write fails: the exe then still has the
  // spent refresh token, and this copy keeps the session going until a later write lands.
  // A copy is never kept over a change that came after it (the exe's sign-in).
  async setItem(key: string, value: string): Promise<void> {
    const mine = ++storedChanges;
    stored.set(key, value);
    const answer = await bridgeRequest("auth-set", { key, value }, STORE_WAIT_MS, true);
    if (mine !== storedChanges) stored.delete(key);
    if (answer.status !== 200) {
      bridgeLog(`auth: session not stored (${answer.body})`);
      throw new Error(`Session not stored (${answer.body})`);
    }
  },
  async removeItem(key: string): Promise<void> {
    const mine = ++storedChanges;
    stored.set(key, null);
    const answer = await bridgeRequest("auth-remove", { key }, STORE_WAIT_MS, true);
    if (mine !== storedChanges) stored.delete(key);
    if (answer.status !== 200) throw new Error(`Session not removed (${answer.body})`);
  },
};

/** Realtime's socket events in the exe's log (not its heartbeats and messages). */
function realtimeLog(kind: string, message: unknown) {
  // Called inside Realtime's socket handlers: never throws (a socket error passes undefined).
  const text = typeof message === "string" ? message : "error";
  if (kind === "transport") bridgeLog(`live: socket ${text.startsWith("connected to") ? "open" : text}`);
  else if (kind === "worker" && text.includes("error")) bridgeLog(`live: heartbeat ${text}`);
}

/**
 * realtime-js 2.11.2 starts a heartbeat worker on every socket open and never stops the old
 * one, whose beats then end the new socket as a heartbeat timeout: each new socket ends the
 * last one's worker first.
 */
function oneWorker(realtime: Realtime) {
  const connect = realtime.connect.bind(realtime);
  realtime.connect = () => {
    if (!realtime.conn) {
      realtime.workerRef?.terminate();
      realtime.workerRef = undefined;
    }
    connect();
  };
}

let client: Promise<Client> | undefined;

/** The Supabase client (loaded once; a failed load is tried again next time). */
export function supabaseClient(): Promise<Client> {
  client ??= import(/* @vite-ignore */ SUPABASE_JS).then(
    (module: { createClient(url: string, key: string, options: object): Client }) => {
      if (!ENGINE_VIEW) return module.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: "pkce" } });
      const sb = module.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          flowType: "pkce",
          storage: bridgeStorage,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
        // Heartbeats from a worker, so a page the browser treats as hidden keeps its socket.
        realtime: { worker: true, logger: realtimeLog },
      });
      oneWorker(sb.realtime);
      return sb;
    },
  );
  client.catch(() => (client = undefined));
  return client;
}

/** The signed-in member's access token (renewed by supabase-js), or null. */
export async function accessToken(): Promise<string | null> {
  const { data } = await (await supabaseClient()).auth.getSession();
  return data.session?.access_token ?? null;
}

function until(session: Session | null) {
  return session?.expires_at ? new Date(session.expires_at * 1000).toISOString() : "?";
}

/** The exe's sign-in messages (engine-bridge.ts passes them on as "lioneye-auth" events). */
async function take(sb: Client, message: string) {
  if (message === "auth-stored") {
    // The exe wrote a new session where this client reads it (each read goes to the store).
    const { data } = await sb.auth.getSession();
    bridgeLog(data.session ? `auth: signed in, until ${until(data.session)}` : "auth: no session after sign-in");
    if (data.session) void checkMember(sb);
  } else if (message === "auth-sign-out") {
    const { error } = await sb.auth.signOut({ scope: "local" });
    bridgeLog(error ? `auth: sign-out failed (${error.message})` : "auth: signed out");
  }
  void syncLive(sb, message === "auth-sign-out");
}

async function startEngineAuth() {
  // Messages that arrive before the client loads wait for it.
  const early: string[] = [];
  let ready: Client | null = null;
  window.addEventListener("lioneye-auth", (event) => {
    const message = (event as CustomEvent<string>).detail;
    // The exe wrote a new session, or is about to delete it: the next read goes to it.
    if (message === "auth-stored" || message === "auth-sign-out") forgetStored();
    if (ready) void take(ready, message);
    else early.push(message);
  });

  const sb = await loadClient();
  // Its start (the stored session read through the exe) ends by stopping renewal when the
  // page looks hidden: renewal starts after it.
  await sb.auth.getSession();
  bridgeLog(`auth: client ready (page ${document.visibilityState})`);
  sb.auth.onAuthStateChange((event, session) => {
    bridgeLog(`auth: ${event}${session ? `, until ${until(session)}` : ""}`);
    // Supabase calls back inside its own lock: check membership after it.
    if (event === "SIGNED_IN" || event === "INITIAL_SESSION") {
      if (session) setTimeout(() => void checkMember(sb), 0);
    }
    if (event === "SIGNED_IN") setTimeout(() => void syncLive(sb), 0);
    if (event === "SIGNED_OUT") setTimeout(() => void syncLive(sb, true), 0);
  });
  // Renewal keeps going though the page is hidden: supabase-js stops it when it sees the
  // page hidden, so it's started again then.
  void sb.auth.startAutoRefresh();
  document.addEventListener("visibilitychange", () => void sb.auth.startAutoRefresh());

  ready = sb;
  for (const message of early.splice(0)) void take(sb, message);
  void startLive(sb);
}

/** The client, tried again every 30 seconds until the CDN answers. */
async function loadClient(): Promise<Client> {
  try {
    return await supabaseClient();
  } catch {
    bridgeLog("auth: Supabase's client not loaded; retrying in 30s");
    await new Promise((resolve) => setTimeout(resolve, 30_000));
    return loadClient();
  }
}

async function checkMember(sb: Client) {
  const { data, error } = await sb.rpc("is_member");
  bridgeLog(error ? `auth: member check failed (${error.message})` : `auth: member ${data === true ? "yes" : "no"}`);
}

if (ENGINE_VIEW) void startEngineAuth();
