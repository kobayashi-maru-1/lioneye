// The PoB worker (plans/web-app.md section 6): Path of Building Community, headless, on the
// Lua 5.2 WebAssembly runtime (pob-runtime/, served from /pob/runtime/) with Lioneye's
// bridge (log-api/src/pob-host.lua, inside PoB's pack). Started by engine.ts; answers one
// call at a time. Each message is a Call; each answer a Reply.
//
// - Arguments go to Lua through a file in the in-memory file system: a string passed
//   through cwrap is copied onto the 1 MB WebAssembly stack, and a build can be bigger.
// - Timeless jewel files: PoB stops and names the file; the worker gets that jewel's whole
//   file (X.zip, or every X.zip.partN up to the first 404) from Cache Storage or the
//   network, restarts PoB once and calculates again. A download that fails stores nothing;
//   only a 404 counts as "doesn't exist". Other files PoB asks for count as absent, as the
//   exe's host_fetch answers (log-api/src/pob.rs).
// - A stopped calculation leaves PoB half-loaded, so PoB restarts (a new Lua state, about
//   4 s) before the retry; the in-memory files, fetched jewel files included, stay.
// - An exception out of WebAssembly (a trap) leaves the runtime unusable: it is dropped and
//   the next call starts a fresh one.
// - WebAssembly memory never shrinks. Past HEAP_SOFT the runtime is replaced when the next
//   call is for a different build (switching loadouts of one build keeps it); past HEAP_HARD
//   it is replaced after the call regardless. So after each answer, Lua collects its garbage
//   whenever its memory is past LUA_COLLECT, before the heap grows to hold it.

export type Call = { id: number; fn: string; args: unknown[] };
export type Info = {
	/** PoB restarts after a jewel file was fetched. */
	restarts: number;
	/** Fresh runtimes after the memory limit or a trap. */
	fresh: number;
	/** WebAssembly memory and Lua's share of it, in MB. */
	heapMb: number;
	luaMb: number;
	/** Time spent starting PoB for this call, in ms (0 when it was running). */
	startMs: number;
};
export type Reply =
	| { id: number; ok: true; json: string; ms: number; info: Info }
	| { id: number; ok: false; error: string; ms: number; info: Info };

type Pin = { tag: string; commit: string; pack: string };
type Runtime = {
	FS: {
		mkdirTree(path: string): void;
		writeFile(path: string, data: Uint8Array | string): void;
		chdir(path: string): void;
	};
	HEAPU8: Uint8Array;
	cwrap(name: string, returns: string, args: string[]): (...args: unknown[]) => unknown;
};
type Lua = {
	runtime: Runtime;
	init(): number;
	dofile(path: string): number;
	dostring(code: string): number;
	call(fn: string, args: string): number;
	result(): string;
	missing(): string;
	memory(): number;
};

const POB = "/pob";
const ARGS_FILE = "/tmp/lioneye-call.json";
const MB = 1048576;
const HEAP_SOFT = 768 * MB;
const HEAP_HARD = 1536 * MB;
// Lua's collector runs late: a calculation leaves about 200 MB live, but Lua lets garbage
// grow to 1 GB and more before collecting, and the WebAssembly heap keeps that peak. A full
// collect past this after a call keeps the heap near 550 MB on a pick-by-pick walk (it was
// 1.7 GB) at no measurable cost (2026-12-01, frostbearer-necro-srs, 112 picks).
const LUA_COLLECT = 400 * MB;
const JEWEL = /^(Data\/TimelessJewelData\/[A-Za-z0-9]+\.zip)(\.part\d+)?$/;
const MAX_PARTS = 64;

// Reads a call's arguments from ARGS_FILE (see the top of this file).
const CALL_FILE_LUA = `
function host_call_file(name, path)
	local f = assert(io.open(path, "rb"))
	local text = f:read("*a")
	f:close()
	return host_call_json(name, text)
end`;

const scope = self as unknown as {
	postMessage(message: Reply): void;
	onmessage: ((event: MessageEvent<Call>) => void) | null;
};

/** A user-facing failure: the runtime itself is fine. */
class Failure extends Error {}

let pin: Pin | undefined;
let files: [string, Uint8Array][] | undefined;
let boot: Uint8Array | undefined;
const jewels = new Map<string, Uint8Array>();
const absent = new Set<string>();
let lua: Lua | undefined;
/** PoB is half-loaded (a stopped calculation or a failed restart): restart before use. */
let stale = false;
/** The build the runtime last calculated, and whether it's past HEAP_SOFT. */
let lastXml: unknown;
let overSoft = false;
let restarts = 0;
let fresh = 0;
let startMs = 0;
/** Lua memory right after the last collect (bytes), for the next collect's threshold. */
let liveAfterCollect = 0;

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(url, init);
	} catch {
		throw new Failure("PoB files not loaded. Reload.");
	}
	if (!response.ok) throw new Failure(`PoB files not loaded (${response.status}). Reload.`);
	return response;
}

// PoB's files: pin.json names the pack (a new deploy may name a new one).
async function loadFiles(): Promise<void> {
	if (files && boot && pin) return;
	pin = (await (await fetchOk("/pob/pin.json", { cache: "no-cache" })).json()) as Pin;
	const packed = await fetchOk(`/pob/${pin.pack}`);
	const stream = packed.body!.pipeThrough(new DecompressionStream("gzip"));
	const raw = new Uint8Array(await new Response(stream).arrayBuffer());
	const indexLength = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
	const index = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + indexLength))) as [string, number][];
	let offset = 4 + indexLength;
	files = index.map(([path, size]) => {
		const data = raw.subarray(offset, offset + size);
		offset += size;
		return [path, data];
	});
	boot = new Uint8Array(await (await fetchOk("/pob/runtime/boot.lua")).arrayBuffer());
}

function write(runtime: Runtime, path: string, data: Uint8Array): void {
	const full = `${POB}/${path}`;
	runtime.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
	runtime.FS.writeFile(full, data);
}

// A new Lua state with PoB and the bridge loaded. Until it succeeds, PoB counts as stale.
function startPob(state: Lua): void {
	stale = true;
	lastXml = undefined;
	liveAfterCollect = 0;
	if (state.init() !== 0) throw new Failure(`PoB not started. Reload. (${state.result()})`);
	for (const name of absent) state.dostring(`host_absent[${JSON.stringify(name)}] = true`);
	if (state.dofile(`${POB}/pob-host.lua`) !== 0) throw new Failure(`PoB not started. Reload. (${state.result()})`);
	if (state.dostring(CALL_FILE_LUA) !== 0) throw new Failure(`PoB not started. Reload. (${state.result()})`);
	stale = false;
}

function restart(state: Lua): void {
	const started = performance.now();
	startPob(state);
	restarts++;
	startMs += performance.now() - started;
}

function dropRuntime(): void {
	if (!lua) return;
	lua = undefined;
	stale = false;
	overSoft = false;
	lastXml = undefined;
	fresh++;
}

async function ready(): Promise<Lua> {
	if (lua && stale) restart(lua);
	if (lua) return lua;
	const started = performance.now();
	await loadFiles();
	const url = new URL("/pob/runtime/pob-runtime.mjs", self.location.origin).href;
	const { default: create } = (await import(/* @vite-ignore */ url)) as {
		default: (options: object) => Promise<Runtime>;
	};
	const runtime = await create({ print: () => {}, printErr: () => {} });
	for (const [path, data] of files!) write(runtime, path, data);
	write(runtime, "boot.lua", boot!);
	for (const [path, data] of jewels) write(runtime, path, data);
	runtime.FS.mkdirTree("/tmp");
	runtime.FS.chdir(POB);
	const init = runtime.cwrap("pob_init", "number", ["string", "string"]);
	const state: Lua = {
		runtime,
		init: () => init(POB, `${POB}/boot.lua`) as number,
		dofile: runtime.cwrap("pob_dofile", "number", ["string"]) as (path: string) => number,
		dostring: runtime.cwrap("pob_dostring", "number", ["string"]) as (code: string) => number,
		call: runtime.cwrap("pob_call", "number", ["string", "string"]) as (fn: string, args: string) => number,
		result: runtime.cwrap("pob_result", "string", []) as () => string,
		missing: runtime.cwrap("pob_missing", "string", []) as () => string,
		memory: runtime.cwrap("pob_memory", "number", []) as () => number,
	};
	startPob(state);
	lua = state;
	startMs += performance.now() - started;
	return state;
}

// One jewel file, from Cache Storage or the network (kept in Cache Storage). Null on a 404.
async function download(name: string): Promise<Uint8Array | null> {
	const url = `https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding/${pin!.commit}/src/${name}`;
	let cache: Cache | undefined;
	try {
		cache = typeof caches === "undefined" ? undefined : await caches.open(`pob-jewels-${pin!.commit}`);
	} catch {
		cache = undefined;
	}
	let response = cache ? await cache.match(url) : undefined;
	if (!response) {
		let fetched: Response;
		try {
			fetched = await fetch(url);
		} catch {
			throw new Failure("Jewel data not downloaded. Retry.");
		}
		if (fetched.status === 404) return null;
		if (!fetched.ok) throw new Failure(`Jewel data not downloaded (${fetched.status}). Retry.`);
		if (cache) await cache.put(url, fetched.clone()).catch(() => undefined);
		response = fetched;
	}
	return new Uint8Array(await response.arrayBuffer());
}

function store(state: Lua, name: string, data: Uint8Array | null): void {
	if (data === null) {
		absent.add(name);
		return;
	}
	jewels.set(name, data);
	write(state.runtime, name, data);
}

// The jewel PoB asked for, whole: X.zip, else every X.zip.partN up to the first 404.
async function supply(state: Lua, name: string): Promise<void> {
	const match = JEWEL.exec(name);
	if (!match) {
		absent.add(name);
		return;
	}
	const zip = match[1];
	if (!jewels.has(zip) && !absent.has(zip)) store(state, zip, await download(zip));
	if (jewels.has(zip)) return;
	for (let part = 0; part < MAX_PARTS; part++) {
		const partName = `${zip}.part${part}`;
		if (jewels.has(partName)) continue;
		if (absent.has(partName)) return;
		const data = await download(partName);
		store(state, partName, data);
		if (data === null) return;
	}
}

async function run(fn: string, args: unknown[]): Promise<string> {
	const text = JSON.stringify({ n: args.length, args: args.map((arg) => (arg === undefined ? null : arg)) });
	const call = JSON.stringify({ n: 2, args: [fn, ARGS_FILE] });
	for (let attempt = 0; attempt < 8; attempt++) {
		// Past HEAP_SOFT, a different build gets a fresh runtime.
		if (lua && overSoft && fn !== "warm" && args[0] !== lastXml) dropRuntime();
		const state = await ready();
		if (fn === "warm") return "{}";
		state.runtime.FS.writeFile(ARGS_FILE, text);
		const status = state.call("host_call_file", call);
		const need = state.missing();
		if (need) {
			stale = true;
			await supply(state, need);
			restart(state);
			continue;
		}
		// Another build: what the last collect left was the old one's.
		if (args[0] !== lastXml) liveAfterCollect = 0;
		lastXml = args[0];
		if (status !== 0) throw new Failure(state.result());
		return state.result();
	}
	throw new Failure("Jewel data incomplete. Retry.");
}

function info(): Info {
	let heap = 0;
	let luaBytes = 0;
	try {
		heap = lua?.runtime.HEAPU8.length ?? 0;
		luaBytes = lua?.memory() ?? 0;
	} catch {
		// A dropped or broken runtime has nothing to report.
	}
	return { restarts, fresh, heapMb: Math.round(heap / MB), luaMb: Math.round(luaBytes / MB), startMs: Math.round(startMs) };
}

async function handle(call: Call): Promise<void> {
	const started = performance.now();
	startMs = 0;
	let reply: Reply;
	try {
		const json = await run(call.fn, call.args);
		reply = { id: call.id, ok: true, json, ms: Math.round(performance.now() - started), info: info() };
	} catch (err) {
		// Anything but a Failure came out of WebAssembly: the runtime can't be trusted.
		if (!(err instanceof Failure)) dropRuntime();
		const error = err instanceof Failure ? err.message : `PoB stopped. Retry. (${String(err)})`;
		reply = { id: call.id, ok: false, error, ms: Math.round(performance.now() - started), info: info() };
	}
	scope.postMessage(reply);
	// After answering, so the caller doesn't wait for it; the next call queues behind it. Not
	// for a runtime about to be restarted or dropped, and past twice what the last collect
	// left, so a build that needs more than LUA_COLLECT live doesn't collect every call.
	try {
		if (lua && !stale && lua.runtime.HEAPU8.length <= HEAP_HARD && lua.memory() > Math.max(LUA_COLLECT, 2 * liveAfterCollect)) {
			lua.dostring("collectgarbage('collect')");
			liveAfterCollect = lua.memory();
		}
	} catch {
		// A trap: the runtime can't be trusted.
		dropRuntime();
	}
	const heap = lua ? lua.runtime.HEAPU8.length : 0;
	if (heap > HEAP_HARD) dropRuntime();
	else overSoft = heap > HEAP_SOFT;
}

/** Calls nobody waits for any more ("cancel", sent past the queue): skipped if not started. */
const cancelled = new Set<number>();

let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
	const call = event.data;
	if (call.fn === "cancel") {
		cancelled.add(call.args[0] as number);
		return;
	}
	queue = queue
		.then(() => {
			if (cancelled.delete(call.id)) {
				scope.postMessage({ id: call.id, ok: false, error: "Cancelled", ms: 0, info: info() });
				return;
			}
			// A cancel that came too late is forgotten with the call.
			return handle(call).finally(() => cancelled.delete(call.id));
		})
		.catch(() => undefined);
};
