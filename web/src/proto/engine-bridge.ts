// Step 1 prototype (plans/web-app.md, "The engine view prototype"; thrown away in step 2).
// In the engine view (the exe's hidden WebView2, log-api/src/engine-view.rs) the guide's
// auto-progress socket (/ws) can't be a real WebSocket: a page on lioneye.dev can't rely on
// reaching 127.0.0.1. This stands in for it over WebView2's own message channel, carrying
// the same text messages, so the guide's code doesn't change:
// - page → exe (wry's window.ipc.postMessage): "ws-open", "ws-close", "ws:<text>", "log:<text>"
// - exe → page: window.__lioneyeBridge.deliver([text, ...]), once per exe tick
// Anywhere else (a browser tab, the exe's own guide) nothing changes. Imported first.

type Ipc = { postMessage(body: string): void };

const ipc = (window as unknown as { ipc?: Ipc }).ipc;
if (ipc) install(ipc);

function install(ipc: Ipc) {
  const Native = window.WebSocket;
  const sockets = new Set<BridgeSocket>();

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
      // A new session in the exe, with the messages a socket gets when it connects.
      ipc.postMessage("ws-open");
      window.setTimeout(() => this.opened(), 0);
    }

    /** Open now (once): the exe's first messages may arrive before the timer runs. */
    opened() {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.fire("open", new Event("open"));
    }

    send(data: string) {
      if (this.readyState !== 1) throw new DOMException("Not open", "InvalidStateError");
      ipc.postMessage(`ws:${String(data)}`);
    }

    close() {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      sockets.delete(this);
      ipc.postMessage("ws-close");
      this.fire("close", new CloseEvent("close", { code: 1000, wasClean: true }));
    }

    deliver(text: string) {
      this.fire("message", new MessageEvent("message", { data: text }));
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

  // The exe's messages since its last tick, in order.
  (window as unknown as { __lioneyeBridge: { deliver(batch: string[] | string): void } }).__lioneyeBridge =
    {
      deliver(batch: string[] | string) {
        // An exe from before batching sends one message per call.
        const all = typeof batch === "string" ? [batch] : batch;
        // The test setup (web/src/proto/ProtoSetup.tsx) isn't the socket's: kept for the
        // component, which may mount later, and announced.
        const texts: string[] = [];
        for (const text of all) {
          if (text.startsWith("proto-setup:")) {
            const json = text.slice("proto-setup:".length);
            window.__lioneyeProtoSetup = json;
            window.dispatchEvent(new CustomEvent("lioneye-proto-setup", { detail: json }));
          } else {
            texts.push(text);
          }
        }
        for (const socket of sockets) {
          socket.opened();
          if (socket.readyState !== 1) continue;
          for (const text of texts) socket.deliver(text);
        }
      },
    };

  // The page's errors, in the exe's log (the window is never shown).
  window.addEventListener("error", (event) => ipc.postMessage(`log:${event.message}`));
  window.addEventListener("unhandledrejection", (event) =>
    ipc.postMessage(`log:${String(event.reason)}`),
  );
  ipc.postMessage(`log:loaded ${location.href}`);
}
