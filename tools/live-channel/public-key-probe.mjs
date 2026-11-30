// Step 1 prototype (plans/web-app.md, "Private channels" test): what the site's public
// key alone can do on Supabase Realtime. Every check should be refused.
//   node tools/live-channel/public-key-probe.mjs <account id>
// The URL and publishable key are public by design. Node 22+ (built-in WebSocket).

const URL_BASE = "https://gkiowgmvrwprijoxrurt.supabase.co";
const KEY = "sb_publishable_E7wvG4MGavymu5OOfGhy9w_2ibM8fLp";

const account = process.argv[2];
if (!/^[0-9a-f-]{36}$/.test(account ?? "")) {
  console.error("Usage: node public-key-probe.mjs <account id>");
  process.exit(2);
}

function join(topic, isPrivate) {
  return new Promise((resolve) => {
    const socket = new WebSocket(
      `${URL_BASE.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${KEY}&vsn=1.0.0`,
    );
    const seen = [];
    const done = (result) => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {}
      resolve({ ...result, seen });
    };
    const timer = setTimeout(() => done({ outcome: "no answer in 10s" }), 10_000);
    socket.onerror = () => done({ outcome: "socket error" });
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          topic: `realtime:${topic}`,
          event: "phx_join",
          payload: {
            config: { broadcast: { ack: false, self: false }, presence: { key: "" }, private: isPrivate },
          },
          ref: "1",
          join_ref: "1",
        }),
      );
    socket.onmessage = (message) => {
      const { event, payload, ref } = JSON.parse(message.data);
      seen.push(`${event} ${JSON.stringify(payload).slice(0, 200)}`);
      if (event === "phx_reply" && ref === "1") {
        if (payload.status !== "ok") return done({ outcome: `refused: ${JSON.stringify(payload.response)}` });
        // Joined: a system message may still refuse it right after.
        setTimeout(() => done({ outcome: "JOINED" }), 2000);
      } else if (event === "system" && payload.status === "error") {
        done({ outcome: `refused after join: ${payload.message}` });
      } else if (event === "phx_close" || event === "phx_error") {
        done({ outcome: `closed: ${event}` });
      }
    };
  });
}

async function restBroadcast(topic, isPrivate) {
  const response = await fetch(`${URL_BASE}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: { apikey: KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ topic, event: "probe", payload: { from: "public-key-probe" }, private: isPrivate }],
    }),
  });
  return `${response.status} ${(await response.text()).slice(0, 200)}`;
}

const checks = [
  ["Join own channel as private", () => join(`user:${account}`, true)],
  ["Join own channel's name as public", () => join(`user:${account}`, false)],
  ["Join any public channel", () => join("probe-public", false)],
];
let failed = false;
for (const [name, run] of checks) {
  const { outcome, seen } = await run();
  // Only Realtime's own refusal counts: no answer or a socket error proves nothing.
  const ok = outcome.startsWith("refused") || outcome.startsWith("closed");
  failed ||= !ok;
  console.log(`${ok ? "PASS" : outcome === "JOINED" ? "FAIL" : "UNSURE"}  ${name}: ${outcome}`);
  if (!ok) for (const line of seen) console.log(`      ${line}`);
}
// A broadcast through the REST endpoint. Realtime answers 202 even when it drops the
// message, so this only records the answer: the engine view's log shows nothing arrives.
console.log(`INFO  REST broadcast to own channel (private): ${await restBroadcast(`user:${account}`, true)}`);
console.log(`INFO  REST broadcast to own channel's name (public): ${await restBroadcast(`user:${account}`, false)}`);
process.exit(failed ? 1 : 0);
