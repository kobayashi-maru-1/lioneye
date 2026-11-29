// The one Vercel function (plans/web-app.md section 2, step 1 prototype): fetches what the
// browser can't read itself, for members only.
//   GET /api/fetch?url=<https URL>   with   Authorization: Bearer <Supabase access token>
// - Members only: the token goes to Supabase's is_member(), which also checks the token.
// - Only the hosts and paths in ALLOWED; each redirect is checked the same way (3 at most).
// - poe.ninja's event streams stay open, so only their first event is returned.
// - Answers up to 4 MB (Vercel's limit is 4.5 MB). Never GGG's sites.
// The answer carries the site's status and content type, plus x-lioneye-hops (redirects
// followed) and x-lioneye-ms (time spent on the site). x-lioneye-from says whose answer it
// is: "site" (passed through, a Cloudflare challenge included) or "function" (its own refusal).

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "";
const SUPABASE_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "";
const USER_AGENT = "Lioneye (lioneye.dev)";
const MAX_BYTES = 4 * 1024 * 1024;
// The whole request, redirects included; under the Hobby plan's default function duration.
const TIMEOUT_MS = 9_000;
const MAX_HOPS = 3;

// Account "Name-1234", league address part, character name: as log-api/src/ninja-character.rs.
const ACCOUNT = "[A-Za-z0-9_]+-\\d+";
const LEAGUE = "[a-z0-9-]+";
const NAME = "[A-Za-z0-9_]+";
const ID = "[A-Za-z0-9_-]{2,64}";

type Rule = { hosts: string[]; path: RegExp; query?: string[]; stream?: boolean };

const ALLOWED: Rule[] = [
	// Build links, in the raw forms the guide's importer asks for (BuildImportForm).
	{ hosts: ["pobb.in"], path: new RegExp(`^/${ID}/raw$`) },
	{ hosts: ["pastebin.com"], path: new RegExp(`^/raw/${ID}$`) },
	{ hosts: ["poe.ninja"], path: new RegExp(`^/pob/raw/${ID}$`) },
	{ hosts: ["maxroll.gg"], path: new RegExp(`^/poe/api/pob/${ID}$`) },
	{ hosts: ["poedb.tw"], path: new RegExp(`^/pob/${ID}/raw$`) },
	{ hosts: ["rentry.co", "rentry.org"], path: new RegExp(`^/${ID}/raw$`) },
	// poe.ninja characters: an account's list and its version, a character's version and data.
	{ hosts: ["poe.ninja"], path: new RegExp(`^/poe1/api/events/characters/${ACCOUNT}$`), stream: true },
	{ hosts: ["poe.ninja"], path: new RegExp(`^/poe1/api/profile/characters/${ACCOUNT}/\\d+$`) },
	{
		hosts: ["poe.ninja"],
		path: new RegExp(`^/poe1/api/events/character/${ACCOUNT}/${LEAGUE}/${NAME}$`),
		stream: true,
	},
	{
		hosts: ["poe.ninja"],
		path: new RegExp(`^/poe1/api/profile/characters/${ACCOUNT}/${LEAGUE}/${NAME}/model/\\d+$`),
	},
	// poe.ninja's unique item lists (their art), as log-api/src/web_data.rs reads them.
	{
		hosts: ["poe.ninja"],
		path: /^\/poe1\/api\/economy\/stash\/current\/item\/overview$/,
		query: ["league", "type"],
	},
];

function rule(url: URL): Rule | undefined {
	if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
	const host = url.hostname.toLowerCase().replace(/^www\./, "");
	return ALLOWED.find(
		(r) =>
			r.hosts.includes(host) &&
			r.path.test(url.pathname) &&
			[...url.searchParams.keys()].every((key) => r.query?.includes(key)),
	);
}

function answer(status: number, text: string, headers: Record<string, string> = {}): Response {
	return new Response(text, {
		status,
		headers: {
			"content-type": "text/plain; charset=utf-8",
			"cache-control": "no-store",
			"x-lioneye-from": "function",
			...headers,
		},
	});
}

async function isMember(token: string): Promise<boolean | "bad token"> {
	const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_member`, {
		method: "POST",
		headers: {
			apikey: SUPABASE_KEY,
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: "{}",
	});
	if (response.status === 401 || response.status === 403) return "bad token";
	if (!response.ok) throw new Error(`membership check failed (${response.status})`);
	return (await response.json()) === true;
}

// Up to MAX_BYTES of a body; null when it's longer. A stream stops after its first event.
async function readBody(response: Response, stream: boolean): Promise<ArrayBuffer | null> {
	const reader = response.body?.getReader();
	if (!reader) return new ArrayBuffer(0);
	const chunks: Uint8Array[] = [];
	let size = 0;
	const decoder = new TextDecoder();
	let text = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			size += value.length;
			if (size > MAX_BYTES) return null;
			if (stream) {
				text += decoder.decode(value, { stream: true });
				// The first finished block with a "data:" line (comments and retry lines skipped).
				const blocks = text.split(/\r?\n\r?\n/);
				blocks.pop(); // not finished yet
				const event = blocks.find((block) => /^data:/m.test(block));
				if (event !== undefined) {
					return new TextEncoder().encode(`${event}\n`).buffer as ArrayBuffer;
				}
			}
		}
	} finally {
		await reader.cancel().catch(() => undefined);
	}
	const out = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out.buffer as ArrayBuffer;
}

// One log line per request (Vercel's runtime logs): what was asked, the answer and whose
// it was, and for a site's refusal its first words (a Cloudflare challenge shows there).
// Never the token.
export async function GET(request: Request): Promise<Response> {
	const started = Date.now();
	const response = await handle(request);
	let target = "?";
	try {
		const url = new URL(new URL(request.url).searchParams.get("url") ?? "");
		target = `${url.host}${url.pathname}${url.search}`;
	} catch {
		// Not a link: logged as "?".
	}
	const from = response.headers.get("x-lioneye-from");
	let note = "";
	if (response.status !== 200) {
		const text = await response
			.clone()
			.text()
			.catch(() => "");
		note = ` | ${text.replace(/\s+/g, " ").slice(0, 160)}`;
	}
	console.log(`fetch ${response.status} ${from} ${Date.now() - started}ms ${target}${note}`);
	return response;
}

async function handle(request: Request): Promise<Response> {
	const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	if (!token) return answer(401, "Not signed in");
	try {
		const member = await isMember(token);
		if (member === "bad token") return answer(401, "Not signed in");
		if (!member) return answer(403, "Not a member");
	} catch {
		return answer(502, "Membership not checked. Retry.");
	}

	let url: URL;
	try {
		url = new URL(new URL(request.url).searchParams.get("url") ?? "");
	} catch {
		return answer(400, "Not a link");
	}
	let allowed = rule(url);
	if (!allowed) return answer(403, "Site not allowed");

	const started = Date.now();
	// One deadline for the whole request, redirects included.
	const signal = AbortSignal.timeout(TIMEOUT_MS);
	let hops = 0;
	try {
		for (;;) {
			const response = await fetch(url, {
				redirect: "manual",
				headers: { "user-agent": USER_AGENT, accept: allowed.stream ? "text/event-stream" : "*/*" },
				signal,
			});
			if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
				await response.body?.cancel().catch(() => undefined);
				const next = new URL(response.headers.get("location")!, url);
				const nextRule = rule(next);
				if (!nextRule) return answer(403, `Redirect not allowed (${next.hostname})`);
				if (++hops > MAX_HOPS) return answer(508, "Too many redirects");
				url = next;
				allowed = nextRule;
				continue;
			}
			const body = await readBody(response, allowed.stream === true);
			if (body === null) return answer(413, "Over 4 MB");
			// These statuses can't carry a body.
			const empty = [204, 205, 304].includes(response.status);
			return new Response(empty ? null : body, {
				status: response.status,
				headers: {
					"content-type": response.headers.get("content-type") ?? "application/octet-stream",
					"cache-control": "no-store",
					// The site's content type comes from another site: never run it on lioneye.dev.
					"x-content-type-options": "nosniff",
					"content-security-policy": "sandbox",
					"x-lioneye-from": "site",
					"x-lioneye-hops": String(hops),
					"x-lioneye-ms": String(Date.now() - started),
				},
			});
		}
	} catch (err) {
		const timedOut = err instanceof Error && err.name === "TimeoutError";
		return answer(504, timedOut ? "Site didn't answer. Retry." : "Site not reached. Retry.", {
			"x-lioneye-ms": String(Date.now() - started),
		});
	}
}
