// Step 1 prototype (plans/web-app.md, "The engine view prototype"; thrown away in step 2).
// In the engine view (the exe's hidden WebView2, log-api/src/engine-view.rs) the guide's
// auto-progress socket (/ws) can't be a real WebSocket: a page on lioneye.dev can't rely on
// reaching 127.0.0.1. This stands in for it over WebView2's own message channel, carrying
// the same text messages, so the guide's code doesn't change:
// - page → exe (wry's window.ipc.postMessage): "ws-open", "ws-close", "ws:<text>",
//   "log:<text>", "hb" (every 5 seconds: the exe makes the window again when they stop)
// - exe → page: window.__lioneyeBridge.deliver([text, ...]), once per exe tick
// On top of a guide page's messages:
// - log lines come as "line:<end>|<log id>|<text>": the guide gets the text, and the last
//   position it handled is kept here, so after a reload, a crash or an exe restart it asks
//   "resume:<end>|<log id>" and the exe reads the log on from there (section 7)
// - "req:<id>|<kind>|<JSON>" asks the exe for game data and characters, "res:<id>|<status>|
//   <body>" answers (bridgeRequest; log-api/src/server.rs bridge_request)
// - a new deploy (/version.json) reloads the page once the game is quiet
// - "link-token:<token>": the current one-time token for lioneye:// links, which the page
//   announces in its presence (engine-live.ts; log-api/src/pc-links.rs)
// Anywhere else (a browser tab, the exe's own guide) nothing changes. Imported first.

type Ipc = { postMessage(body: string): void };

const ipc = (window as unknown as { ipc?: Ipc }).ipc;

/** True in the engine view: the exe's bridge is here. */
export const ENGINE_VIEW = ipc !== undefined;

/** One line in the exe's log (engine view only; the window is never shown). */
export function bridgeLog(text: string) {
  ipc?.postMessage(`log:${text}`);
}

/** The exe's current token for lioneye:// links (32 hex characters), once it's sent one. */
let linkToken: string | null = null;

export function currentLinkToken() {
  return linkToken;
}

/** Where the last handled log line ended, and in which log (kept across reloads). */
const POSITION_KEY = "lioneye-log-position";
/**
 * A line's position is kept this long after it's handed to the guide, so its handling
 * (often async: the route, PoB) is saved first. A line read twice does no harm.
 */
const SETTLE_MS = 3000;
const HEARTBEAT_MS = 5000;
/** How often the deployed version is checked. */
const VERSION_EVERY_MS = 60_000;
/** A new version reloads the page only after this long with no log line. */
const QUIET_MS = 10_000;

type Position = { end: number; file: string };

function keptPosition(): Position | null {
  try {
    const kept = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "null") as Position | null;
    return kept && typeof kept.end === "number" && typeof kept.file === "string" ? kept : null;
  } catch {
    return null;
  }
}

type Waiting = {
  message: string;
  /** Sent again to the next session when this one ends unanswered (session storage). */
  durable: boolean;
  resolve(answer: BridgeAnswer): void;
  reject(error: Error): void;
};

/** Requests waiting for the exe's answer, by id. */
const waiting = new Map<number, Waiting>();
/** Ids of requests to send when the page's session opens, oldest first. */
let unsent: number[] = [];
let nextRequest = 1;
/** Whether a socket (the exe's session for this page) is open. */
let sessionOpen = () => false;

export type BridgeAnswer = { status: number; body: string };

/**
 * Asks the exe (engine view only): `kind` is "data", "character", "ggg-characters",
 * "ggg-character" or the session store's "auth-get", "auth-set", "auth-remove"
 * (server.rs bridge_request). Made before the page's session opens, it's sent once it
 * does. Rejects with a guide message when this isn't the engine view, the session ends
 * first, or the exe doesn't answer in `timeoutMs` (its own downloads allow a minute
 * each). `durable`: a session that ends unanswered doesn't reject it; it goes to the next
 * one (in order), until `timeoutMs`.
 */
export function bridgeRequest(
  kind: string,
  params: Record<string, unknown>,
  timeoutMs = 200_000,
  durable = false,
): Promise<BridgeAnswer> {
  if (!ipc) return Promise.reject(new Error("Lioneye not reached. Retry."));
  const id = nextRequest++;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      waiting.delete(id);
      reject(new Error("Lioneye didn't answer. Retry."));
    }, timeoutMs);
    const message = `ws:req:${id}|${kind}|${JSON.stringify(params)}`;
    waiting.set(id, {
      message,
      durable,
      resolve(answer) {
        window.clearTimeout(timer);
        resolve(answer);
      },
      reject(error) {
        window.clearTimeout(timer);
        reject(error);
      },
    });
    if (sessionOpen()) ipc.postMessage(message);
    else unsent.push(id);
  });
}

/** Sends the requests waiting for a session, oldest first. */
function sendUnsent(post: (message: string) => void) {
  const ids = unsent.sort((a, b) => a - b);
  unsent = [];
  for (const id of ids) {
    const request = waiting.get(id);
    if (request) post(request.message);
  }
}

/** The page's session ended: its unanswered requests never will be, but durable ones go again. */
function failWaiting() {
  for (const [id, request] of [...waiting]) {
    if (request.durable) {
      if (!unsent.includes(id)) unsent.push(id);
      continue;
    }
    waiting.delete(id);
    request.reject(new Error("Lioneye not reached. Retry."));
  }
  unsent = unsent.filter((id) => waiting.has(id));
}

if (ipc) install(ipc);

function install(ipc: Ipc) {
  const Native = window.WebSocket;
  const sockets = new Set<BridgeSocket>();
  sessionOpen = () => [...sockets].some((socket) => socket.readyState === 1);

  class BridgeSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    readyState = 0;
    readonly url: string;
    readonly protocol = "";
    readonly extensions = "";
    binaryType: BinaryType = "blob";
    readonly bufferedAmount = 0;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;

    constructor(url: string) {
      super();
      this.url = url;
      sockets.add(this);
      // A new session in the exe, with the messages a socket gets when it connects; then
      // the log read on from the last line this page handled.
      ipc.postMessage("ws-open");
      const kept = keptPosition();
      if (kept) ipc.postMessage(`ws:resume:${kept.end}|${kept.file}`);
      window.setTimeout(() => this.opened(), 0);
    }

    /** Open now (once): the exe's first messages may arrive before the timer runs. */
    opened() {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      // Requests made while no session was open go to this one.
      sendUnsent((message) => ipc.postMessage(message));
      this.fire("open", new Event("open"));
    }

    send(data: string) {
      if (this.readyState !== 1) throw new DOMException("Not open", "InvalidStateError");
      ipc.postMessage(`ws:${String(data)}`);
    }

    close() {
      if (this.readyState >= 2) return;
      ipc.postMessage("ws-close");
      this.closed(1000);
    }

    /** Closed (by the page, or the exe ended the session): the guide reconnects. */
    closed(code: number) {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      sockets.delete(this);
      failWaiting();
      this.fire("close", new CloseEvent("close", { code, wasClean: code === 1000 }));
    }

    /** False when the guide's handler failed on it (logged; the batch goes on). */
    deliver(text: string) {
      try {
        this.fire("message", new MessageEvent("message", { data: text }));
        return true;
      } catch (error) {
        ipc.postMessage(`log:message not handled (${String(error)}): ${text.slice(0, 200)}`);
        return false;
      }
    }

    private fire(type: "open" | "message" | "close", event: Event) {
      this.dispatchEvent(event);
      const handler = this[`on${type}`] as ((event: Event) => void) | null;
      handler?.call(this, event);
    }
  }

  // Only the auto-progress socket goes over the bridge.
  const Socket = function (url: string | URL, protocols?: string | string[]) {
    const path = new URL(String(url), location.href).pathname;
    return path === "/ws" ? new BridgeSocket(String(url)) : new Native(url, protocols);
  } as unknown as typeof WebSocket;
  Object.assign(Socket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  window.WebSocket = Socket;

  // Positions handed to the guide, oldest first, until they're kept.
  const handed: (Position & { at: number })[] = [];
  let lastLine = 0;
  const keep = (settled: number) => {
    let last: Position | undefined;
    while (handed.length > 0 && handed[0].at <= settled) last = handed.shift();
    if (!last) return;
    try {
      localStorage.setItem(POSITION_KEY, JSON.stringify({ end: last.end, file: last.file }));
    } catch {
      // Storage blocked: the exe starts from the log's end next time, as without a position.
    }
  };
  window.setInterval(() => keep(performance.now() - SETTLE_MS), 1000);

  // The exe's messages since its last tick, in order.
  (window as unknown as { __lioneyeBridge: { deliver(batch: string[] | string): void } }).__lioneyeBridge =
    {
      deliver(batch: string[] | string) {
        // An exe from before batching sends one message per call.
        const all = typeof batch === "string" ? [batch] : batch;
        for (const socket of sockets) socket.opened();
        const open = [...sockets].filter((socket) => socket.readyState === 1);
        for (const text of all) {
          if (text.startsWith("proto-setup:")) {
            // The test setup (web/src/proto/ProtoSetup.tsx) isn't the socket's: kept for
            // the component, which may mount later, and announced.
            const json = text.slice("proto-setup:".length);
            window.__lioneyeProtoSetup = json;
            window.dispatchEvent(new CustomEvent("lioneye-proto-setup", { detail: json }));
          } else if (text.startsWith("res:")) {
            answer(text.slice("res:".length));
          } else if (text === "auth-stored" || text === "auth-sign-out") {
            // The exe's sign-in (engine-auth.ts takes it); never the guide's.
            window.dispatchEvent(new CustomEvent("lioneye-auth", { detail: text }));
          } else if (text.startsWith("link-token:")) {
            // Never the guide's: engine-live.ts announces it.
            const token = text.slice("link-token:".length);
            if (/^[0-9a-f]{32}$/.test(token) && token !== linkToken) {
              linkToken = token;
              window.dispatchEvent(new Event("lioneye-link-token"));
            }
          } else if (text === "session-closed") {
            // The exe ended this page's session (engine-view.rs; e.g. it fell behind on a
            // big resume): the guide reconnects, and the new session resumes from the kept
            // position.
            // What it handled is kept now, so the resume moves on rather than repeating.
            keep(Number.POSITIVE_INFINITY);
            ipc.postMessage("log:session ended by the exe: reconnecting");
            for (const socket of [...sockets]) socket.closed(1006);
          } else if (text.startsWith("line:")) {
            const line = parseLine(text.slice("line:".length));
            if (!line) continue;
            let handled = false;
            for (const socket of open) if (socket.deliver(line.text)) handled = true;
            // Only a line the guide took counts as handled.
            if (handled) {
              handed.push({ end: line.end, file: line.file, at: performance.now() });
              lastLine = performance.now();
            }
          } else {
            for (const socket of open) socket.deliver(text);
          }
        }
      },
    };

  // Alive: the exe makes the window again when these stop (a crashed or hung WebView2).
  ipc.postMessage("hb");
  window.setInterval(() => ipc.postMessage("hb"), HEARTBEAT_MS);

  // A new deploy: reload between game events (no log line for a while, no request out),
  // with every handled line's position kept; the page resumes from there.
  let newBuild: string | null = null;
  const checkVersion = async () => {
    try {
      const response = await fetch("/version.json", { cache: "no-store" });
      if (!response.ok) return;
      const { build } = (await response.json()) as { build?: unknown };
      if (typeof build === "string" && build !== __LIONEYE_BUILD__) {
        newBuild = build;
        ipc.postMessage(`log:new version ${build} (this ${__LIONEYE_BUILD__}): reloading when quiet`);
      }
    } catch {
      // Site not reached: checked again next time.
    }
  };
  window.setInterval(() => {
    if (newBuild === null) return;
    if (performance.now() - lastLine < QUIET_MS || waiting.size > 0) return;
    keep(Number.POSITIVE_INFINITY);
    ipc.postMessage(`log:reloading for ${newBuild}`);
    newBuild = null;
    location.reload();
  }, 1000);
  window.setInterval(() => {
    if (newBuild === null) void checkVersion();
  }, VERSION_EVERY_MS);

  // The page's errors, in the exe's log (the window is never shown).
  window.addEventListener("error", (event) => ipc.postMessage(`log:${event.message}`));
  window.addEventListener("unhandledrejection", (event) =>
    ipc.postMessage(`log:${String(event.reason)}`),
  );
  ipc.postMessage(`log:loaded ${location.href} (build ${__LIONEYE_BUILD__})`);
}

/** "<end>|<log id>|<text>" → its parts. */
function parseLine(rest: string): (Position & { text: string }) | null {
  const first = rest.indexOf("|");
  const second = rest.indexOf("|", first + 1);
  if (first < 0 || second < 0) return null;
  const end = Number(rest.slice(0, first));
  if (!Number.isSafeInteger(end)) return null;
  return { end, file: rest.slice(first + 1, second), text: rest.slice(second + 1) };
}

/** "<id>|<status>|<body>": the answer to a bridgeRequest. */
function answer(rest: string) {
  const first = rest.indexOf("|");
  const second = rest.indexOf("|", first + 1);
  if (first < 0 || second < 0) return;
  const id = Number(rest.slice(0, first));
  const request = waiting.get(id);
  if (!request) return;
  waiting.delete(id);
  request.resolve({ status: Number(rest.slice(first + 1, second)), body: rest.slice(second + 1) });
}
