// Step 1 prototype: loads Path of Building and Lioneye's PoB bridge (log-api/src/pob-host.lua)
// into the WebAssembly runtime and calculates real builds, as the browser worker will.
// Usage: node pob-load-test.mjs <dist-dir> <pob-dir> <pob-host.lua> <pob-commit> <build-code-file>...
// Reports load time, time per calculation, memory, and each build's headline numbers.
// Timeless jewel files are fetched on demand (fetch, write, retry), as the plan describes.
// With POB_OUT set, writes each build's XML and JSON there (<name>.xml, <name>.json) for the
// exe parity test (parity-compare.mjs).

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const [distArg, pobArg, hostArg, commit, ...buildFiles] = process.argv.slice(2);
const dist = resolve(distArg);
const pobDir = resolve(pobArg);
const POB = "/pob";
const outDir = process.env.POB_OUT ? resolve(process.env.POB_OUT) : null;
if (outDir) await mkdir(outDir, { recursive: true });
const JEWEL_BASE = `https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding/${commit}/src/`;

const now = () => performance.now();
const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`;
const mb = (bytes) => `${(bytes / 1048576).toFixed(0)} MB`;

const { default: createModule } = await import(pathToFileURL(`${dist}/pob-runtime.mjs`).href);
const M = await createModule({ print: (t) => process.stdout.write(`  [pob] ${t}\n`), printErr: (t) => process.stderr.write(`  [pob!] ${t}\n`) });
const init = M.cwrap("pob_init", "number", ["string", "string"]);
const dofile = M.cwrap("pob_dofile", "number", ["string"]);
const dostring = M.cwrap("pob_dostring", "number", ["string"]);
const call = M.cwrap("pob_call", "number", ["string", "string"]);
const result = M.cwrap("pob_result", "string", []);
const missing = M.cwrap("pob_missing", "string", []);
const memory = M.cwrap("pob_memory", "number", []);

// Copy PoB's files into the in-memory file system.
let t = now();
let files = 0;
let bytes = 0;
const luaFiles = [];
async function copyTree(dir) {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		const target = `${POB}/${relative(pobDir, full).split("\\").join("/")}`;
		if (entry.isDirectory()) {
			M.FS.mkdirTree(target);
			await copyTree(full);
		} else {
			const data = await readFile(full);
			M.FS.writeFile(target, data);
			files++;
			bytes += data.length;
			if (target.endsWith(".lua")) luaFiles.push(target);
		}
	}
}
M.FS.mkdirTree(POB);
await copyTree(pobDir);
M.FS.writeFile(`${POB}/boot.lua`, await readFile(`${dist}/boot.lua`));
M.FS.writeFile(`${POB}/pob-host.lua`, await readFile(resolve(hostArg)));
console.log(`Copied ${files} PoB files (${mb(bytes)}) into memory in ${seconds(now() - t)}`);

let failed = 0;
function fail(what) {
	console.log(`FAIL ${what}`);
	failed++;
}

// Start Lua and PoB.
t = now();
M.FS.chdir(POB);
if (init(POB, `${POB}/boot.lua`) !== 0) {
	fail(`init: ${result()}`);
	process.exit(1);
}
const absentNames = new Set();

// Compile every PoB Lua file first (as the exe's bundled_lua_compiles test does), so any
// syntax Lua 5.2 can't read shows up with its file and line instead of as one load error.
// lua/sha1/lua53_ops.lua is the sha1 library's Lua 5.3 version (5.3's bitwise operators);
// on Lua 5.2 the library loads its bit32 version instead, so this file is never read.
const NOT_FOR_52 = new Set([`${POB}/lua/sha1/lua53_ops.lua`]);
const unreadable = [];
for (const path of luaFiles.filter((p) => !NOT_FOR_52.has(p))) {
	if (dostring(`local f, e = loadfile(${JSON.stringify(path)}) if not f then error(e, 0) end`) !== 0) {
		unreadable.push(result());
	}
}
if (unreadable.length > 0) {
	fail(`${unreadable.length} of ${luaFiles.length} PoB Lua files don't compile on Lua 5.2:`);
	for (const line of unreadable) console.log(`  ${line}`);
	process.exit(1);
}
console.log(`PASS all ${luaFiles.length} PoB Lua files compile on Lua 5.2`);
if (dofile(`${POB}/pob-host.lua`) !== 0) {
	fail(`PoB start: ${result()}`);
	process.exit(1);
}
console.log(`PoB and the bridge started in ${seconds(now() - t)}; Lua memory ${mb(memory())}`);

// A calculation that stopped part-way leaves PoB half-way through loading a build (the
// tree's active spec missing, Modules/Build.lua:792), so PoB restarts before the retry.
// The Lua state is new; the in-memory files, including fetched jewel files, stay.
let restarts = 0;
function restart() {
	const started = now();
	if (init(POB, `${POB}/boot.lua`) !== 0) throw new Error(`restart init: ${result()}`);
	for (const name of absentNames) dostring(`host_absent[${JSON.stringify(name)}] = true`);
	if (dofile(`${POB}/pob-host.lua`) !== 0) throw new Error(`restart PoB: ${result()}`);
	restarts++;
	console.log(`  PoB restarted in ${seconds(now() - started)}`);
}

// A jewel file PoB stopped for: fetch it and write it in, or mark it absent on a 404.
async function supply(name) {
	const url = JEWEL_BASE + name;
	let response;
	try {
		response = await fetch(url);
	} catch (err) {
		console.log(`  jewel file ${name}: not reached (${err.message}); nothing stored`);
		return false;
	}
	if (response.status === 404) {
		absentNames.add(name);
		console.log(`  jewel file ${name}: doesn't exist (normal end of parts)`);
		return true;
	}
	if (!response.ok) {
		console.log(`  jewel file ${name}: download failed (${response.status}); nothing stored`);
		return false;
	}
	const data = new Uint8Array(await response.arrayBuffer());
	const target = `${POB}/${name}`;
	M.FS.mkdirTree(target.slice(0, target.lastIndexOf("/")));
	M.FS.writeFile(target, data);
	console.log(`  jewel file ${name}: ${mb(data.length)}`);
	return true;
}

// host_stats with the plan's fetch-then-retry: a call that left a missing file is never used.
function stats(xml) {
	return hostCall("host_stats", [xml, null, null, null, null, null, null, null, null]);
}

// Any bridge call, with the same fetch-then-retry.
async function hostCall(fn, list) {
	const args = JSON.stringify({ n: list.length, args: list });
	for (let attempt = 0; attempt < 40; attempt++) {
		const status = call(fn, args);
		const need = missing();
		if (need) {
			// Restarted either way: a call stopped part-way leaves PoB half-loaded.
			const got = await supply(need);
			restart();
			if (!got) return { error: `couldn't get ${need}` };
			continue;
		}
		return status === 0 ? { json: result() } : { error: result() };
	}
	return { error: "too many retries" };
}

function decode(code) {
	const b64 = code.trim().replace(/-/g, "+").replace(/_/g, "/");
	return inflateSync(Buffer.from(b64, "base64")).toString("utf8");
}

for (const file of buildFiles) {
	const name = file.split(/[\\/]/).pop();
	const stem = name.replace(/\.[^.]*$/, "");
	let xml;
	try {
		xml = decode(await readFile(file, "utf8"));
	} catch (err) {
		fail(`${name}: couldn't decode (${err.message})`);
		continue;
	}
	if (outDir) await writeFile(join(outDir, `${stem}.xml`), xml);
	t = now();
	const first = await stats(xml);
	const firstTime = now() - t;
	if (first.error) {
		fail(`${name}: ${first.error}`);
		continue;
	}
	t = now();
	const second = await stats(xml);
	const secondTime = now() - t;
	if (outDir) await writeFile(join(outDir, `${stem}.json`), first.json);
	const data = JSON.parse(first.json);
	console.log(`PASS ${name}: first ${seconds(firstTime)}, again ${seconds(secondTime)}, ${first.json.length} bytes of JSON`);
	console.log(`  loadout: ${JSON.stringify(data.loadout)}; ${Array.isArray(data.loadouts) ? data.loadouts.length : "?"} loadouts`);
	console.log(`  headline: ${JSON.stringify(data.headline).slice(0, 400)}`);
	if (Array.isArray(data.warnings) && data.warnings.length) console.log(`  warnings: ${JSON.stringify(data.warnings).slice(0, 300)}`);
	if (second.error) fail(`${name} (again): ${second.error}`);
}

// Corpus mode (POB_CORPUS, with POB_OUT): the step 1 parity run's wider set
// (plans/web-app.md, "Browser PoB matches today's exe"). log-api's dump_stats does the same
// with its PoB (POB_CORPUS), and parity-compare.mjs compares the two folders:
// - builds/<name>.xml: host_stats on the saved loadout (<name>~default.json), on every
//   loadout it lists (<name>~L<n>.json, n from 1 in that list's order), and a full
//   host_compare (<name>~compare.json)
// - imports/<name>/{entry,items,passives}.json: saved pathofexile.com answers, through
//   host_import twice (import-<name>.xml, import-<name>-again.xml), then host_stats on the
//   first (import-<name>.json)
const corpus = process.env.POB_CORPUS ? resolve(process.env.POB_CORPUS) : null;
if (corpus) {
	if (!outDir) {
		fail("POB_CORPUS needs POB_OUT");
		process.exit(1);
	}
	// As dump_stats does: every call is made even after one fails, and a failure is written
	// as <name>.error.txt, so the comparison counts it.
	const timed = async (label, run) => {
		const started = now();
		const answer = await run();
		const ms = now() - started;
		if (answer.error) fail(`${label}: ${answer.error}`);
		else console.log(`PASS ${label}: ${seconds(ms)}`);
		return answer;
	};
	const save = (name, answer, ext) =>
		answer.error
			? writeFile(join(outDir, `${name}.error.txt`), answer.error)
			: writeFile(join(outDir, `${name}.${ext}`), answer.json);
	const buildDir = join(corpus, "builds");
	for (const file of (await readdir(buildDir)).filter((f) => f.endsWith(".xml")).sort()) {
		const stem = file.slice(0, -".xml".length);
		const xml = await readFile(join(buildDir, file), "utf8");
		const first = await timed(`${stem} default`, () => stats(xml));
		await save(`${stem}~default`, first, "json");
		const answer = first.error ? {} : JSON.parse(first.json);
		const names = answer.loadouts ?? [];
		for (const [i, loadout] of names.entries()) {
			const one = await timed(`${stem} loadout ${i + 1} (${loadout})`, () =>
				hostCall("host_stats", [xml, loadout, null, null, null, null, null, null, null]),
			);
			await save(`${stem}~L${i + 1}`, one, "json");
		}
		// On the saved loadout by name: "the loadout picked last" would depend on restarts.
		const compare = await timed(`${stem} compare`, () =>
			hostCall("host_compare", [xml, answer.loadout ?? null, true, null, null, null, null, null, null, null]),
		);
		await save(`${stem}~compare`, compare, "json");
	}
	const importDir = join(corpus, "imports");
	const imports = (await readdir(importDir, { withFileTypes: true }).catch(() => []))
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name);
	for (const name of imports.sort()) {
		const read = (part) => readFile(join(importDir, name, `${part}.json`), "utf8");
		const parts = [await read("entry"), await read("items"), await read("passives"), null];
		const one = await timed(`import ${name}`, () => hostCall("host_import", parts));
		const two = await timed(`import ${name} again`, () => hostCall("host_import", parts));
		await save(`import-${name}-again`, two, "xml");
		if (!one.error) {
			const answer = await timed(`import ${name} stats`, () => stats(one.json));
			await save(`import-${name}`, answer, "json");
		}
		await save(`import-${name}`, one, "xml");
	}
}

const heap = process.memoryUsage();
console.log(`Restarts for jewel files: ${restarts}`);
console.log(`Lua memory ${mb(memory())}; WebAssembly memory ${mb(M.HEAPU8 ? M.HEAPU8.length : 0)}; Node RSS ${mb(heap.rss)}`);
console.log(failed === 0 ? "All builds calculated" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
