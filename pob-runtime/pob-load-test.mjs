// Step 1 prototype: loads Path of Building and Lioneye's PoB bridge (log-api/src/pob-host.lua)
// into the WebAssembly runtime and calculates real builds, as the browser worker will.
// Usage: node pob-load-test.mjs <dist-dir> <pob-dir> <pob-host.lua> <pob-commit> <build-code-file>...
// Reports load time, time per calculation, memory, and each build's headline numbers.
// Timeless jewel files are fetched on demand (fetch, write, retry), as the plan describes.

import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const [distArg, pobArg, hostArg, commit, ...buildFiles] = process.argv.slice(2);
const dist = resolve(distArg);
const pobDir = resolve(pobArg);
const POB = "/pob";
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

// A jewel file PoB stopped for: fetch it and write it in, or mark it absent on a 404.
async function supply(name) {
	const url = JEWEL_BASE + name;
	const response = await fetch(url);
	if (response.status === 404) {
		dostring(`host_absent[${JSON.stringify(name)}] = true`);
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
async function stats(xml) {
	const args = JSON.stringify({ n: 9, args: [xml, null, null, null, null, null, null, null, null] });
	for (let attempt = 0; attempt < 40; attempt++) {
		const status = call("host_stats", args);
		const need = missing();
		if (need) {
			if (!(await supply(need))) return { error: `couldn't get ${need}` };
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

function headline(json) {
	const data = JSON.parse(json);
	const keys = Object.keys(data);
	const found = {};
	const want = ["CombinedDPS", "TotalDPS", "FullDPS", "Life", "EnergyShield", "TotalEHP", "FireResist", "ColdResist", "LightningResist"];
	const visit = (value, depth) => {
		if (depth > 4 || value == null || typeof value !== "object") return;
		for (const [key, child] of Object.entries(value)) {
			if (want.includes(key) && typeof child === "number" && !(key in found)) found[key] = Math.round(child);
			else visit(child, depth + 1);
		}
	};
	visit(data, 0);
	return { keys, found };
}

for (const file of buildFiles) {
	const name = file.split(/[\\/]/).pop();
	let xml;
	try {
		xml = decode(await readFile(file, "utf8"));
	} catch (err) {
		fail(`${name}: couldn't decode (${err.message})`);
		continue;
	}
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
	const { keys, found } = headline(first.json);
	console.log(`PASS ${name}: first ${seconds(firstTime)}, again ${seconds(secondTime)}, ${first.json.length} bytes of JSON`);
	console.log(`  top-level keys: ${keys.join(", ")}`);
	console.log(`  headline: ${JSON.stringify(found)}`);
	if (second.error) fail(`${name} (again): ${second.error}`);
}

const heap = process.memoryUsage();
console.log(`Lua memory ${mb(memory())}; WebAssembly memory ${mb(M.HEAPU8 ? M.HEAPU8.length : 0)}; Node RSS ${mb(heap.rss)}`);
console.log(failed === 0 ? "All builds calculated" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
