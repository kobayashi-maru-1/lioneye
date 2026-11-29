// The PoB worker (plans/web-app.md section 6): Path of Building Community, headless, on the
// Lua 5.2 WebAssembly runtime (pob-runtime/, served from /pob/runtime/) with Lioneye's
// bridge (log-api/src/pob-host.lua, inside PoB's pack). Started by engine.ts; answers one
// call at a time. Each message is a Call; each answer a Reply.
//
// - Timeless jewel files: PoB stops and names the file; the worker downloads it (or takes
//   it from Cache Storage), restarts PoB and calculates again. A download that fails stores
//   nothing; only a 404 counts as "doesn't exist" (the normal end of a jewel's parts).
// - A stopped calculation leaves PoB half-loaded, so PoB restarts (a new Lua state, about
//   4 s) before the retry; the in-memory files, fetched jewel files included, stay.
// - WebAssembly memory never shrinks, so past HEAP_LIMIT the whole runtime is dropped
//   after the call and the next call starts a fresh one.

export type Call = { id: number; fn: string; args: unknown[] };
export type Info = {
	/** PoB restarts after a jewel file was fetched. */
	restarts: number;
	/** Fresh runtimes after the memory limit. */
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
		writeFile(path: string, data: Uint8Array): void;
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
const HEAP_LIMIT = 768 * 1048576;
const JEWEL = /^Data\/TimelessJewelData\/[A-Za-z0-9]+\.zip(\.part\d+)?$/;
const MB = 1048576;

const scope = self as unknown as {
	postMessage(message: Reply): void;
	onmessage: ((event: MessageEvent<Call>) => void) | null;
};

let pin: Pin | undefined;
let files: [string, Uint8Array][] | undefined;
let boot: Uint8Array | undefined;
const jewels = new Map<string, Uint8Array>();
const absent = new Set<string>();
let lua: Lua | undefined;
let restarts = 0;
let fresh = 0;
let startMs = 0;

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
	const response = await fetch(url, init);
	if (!response.ok) throw new Error(`${url} not loaded (${response.status})`);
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

// A new Lua state with PoB and the bridge loaded. Throws if PoB doesn't start.
function startPob(state: Lua): void {
	if (state.init() !== 0) throw new Error(`PoB didn't start: ${state.result()}`);
	for (const name of absent) state.dostring(`host_absent[${JSON.stringify(name)}] = true`);
	if (state.dofile(`${POB}/pob-host.lua`) !== 0) throw new Error(state.result());
}

// A calculation stopped for a jewel file whose download then failed: PoB is half-loaded.
let stale = false;

async function ready(): Promise<Lua> {
	if (lua && stale) {
		const started = performance.now();
		startPob(lua);
		stale = false;
		restarts++;
		startMs += performance.now() - started;
	}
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

// One timeless jewel file into memory: from Cache Storage, else downloaded and kept there.
async function supply(state: Lua, name: string): Promise<void> {
	if (!JEWEL.test(name)) throw new Error(`PoB asked for ${name}; only timeless jewel data is allowed`);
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
			throw new Error("Jewel data not downloaded. Retry.");
		}
		if (fetched.status === 404) {
			absent.add(name);
			return;
		}
		if (!fetched.ok) throw new Error(`Jewel data not downloaded (${fetched.status}). Retry.`);
		if (cache) await cache.put(url, fetched.clone()).catch(() => undefined);
		response = fetched;
	}
	const data = new Uint8Array(await response.arrayBuffer());
	jewels.set(name, data);
	write(state.runtime, name, data);
}

async function run(fn: string, args: unknown[]): Promise<string> {
	const text = JSON.stringify({ n: args.length, args: args.map((arg) => (arg === undefined ? null : arg)) });
	for (let attempt = 0; attempt < 40; attempt++) {
		const state = await ready();
		if (fn === "warm") return "{}";
		const status = state.call(fn, text);
		const need = state.missing();
		if (need) {
			try {
				await supply(state, need);
			} catch (err) {
				stale = true;
				throw err;
			}
			const started = performance.now();
			startPob(state);
			startMs += performance.now() - started;
			restarts++;
			continue;
		}
		if (status !== 0) throw new Error(state.result());
		return state.result();
	}
	throw new Error("Too many jewel files");
}

function info(): Info {
	return {
		restarts,
		fresh,
		heapMb: Math.round((lua?.runtime.HEAPU8.length ?? 0) / MB),
		luaMb: Math.round((lua?.memory() ?? 0) / MB),
		startMs: Math.round(startMs),
	};
}

async function handle(call: Call): Promise<void> {
	const started = performance.now();
	startMs = 0;
	let reply: Reply;
	try {
		const json = await run(call.fn, call.args);
		reply = { id: call.id, ok: true, json, ms: Math.round(performance.now() - started), info: info() };
	} catch (err) {
		const error = err instanceof Error ? err.message : String(err);
		reply = { id: call.id, ok: false, error, ms: Math.round(performance.now() - started), info: info() };
	}
	if (lua && lua.runtime.HEAPU8.length > HEAP_LIMIT) {
		lua = undefined;
		fresh++;
	}
	scope.postMessage(reply);
}

let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
	const call = event.data;
	queue = queue.then(() => handle(call));
};
