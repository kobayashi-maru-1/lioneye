// Step 1 parity test: compares the browser runtime's answers (pob-load-test.mjs with
// POB_OUT) with the exe's for the same builds (log-api's dump_stats with POB_DUMP_DIR).
// Usage: node parity-compare.mjs <browser-dir> <exe-dir>
// Numbers match within a relative 1e-9 (LuaJIT and Lua 5.2 print doubles differently);
// everything else must be identical. Lists each build's differences by JSON path.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const [browserDir, exeDir] = process.argv.slice(2);
const SHOW = 25;
const TOLERANCE = 1e-9;

function sameNumber(a, b) {
	if (a === b) return true;
	const scale = Math.max(Math.abs(a), Math.abs(b));
	return Math.abs(a - b) <= TOLERANCE * scale;
}

function short(value) {
	const text = JSON.stringify(value);
	return text === undefined ? "missing" : text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

// Every path where the two answers differ.
function diff(a, b, path, out) {
	if (typeof a === "number" && typeof b === "number") {
		if (!sameNumber(a, b)) out.push(`${path}: browser ${a}, exe ${b}`);
		return;
	}
	const aObject = a !== null && typeof a === "object";
	const bObject = b !== null && typeof b === "object";
	if (!aObject || !bObject || Array.isArray(a) !== Array.isArray(b)) {
		if (a !== b) out.push(`${path}: browser ${short(a)}, exe ${short(b)}`);
		return;
	}
	if (Array.isArray(a)) {
		if (a.length !== b.length) out.push(`${path}: browser ${a.length} entries, exe ${b.length}`);
		for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
		return;
	}
	for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
		diff(a[key], b[key], path ? `${path}.${key}` : key, out);
	}
}

async function readIf(path) {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
}

const builds = (await readdir(browserDir)).filter((f) => f.endsWith(".json")).sort();
if (builds.length === 0) {
	console.log(`FAIL no browser answers in ${browserDir}`);
	process.exit(1);
}

let failed = 0;
for (const file of builds) {
	const name = file.slice(0, -".json".length);
	const browser = JSON.parse(await readFile(join(browserDir, file), "utf8"));
	const exeText = await readIf(join(exeDir, file));
	if (exeText === null) {
		const error = await readIf(join(exeDir, `${name}.error.txt`));
		console.log(`FAIL ${name}: the exe gave no answer${error ? ` (${error.trim()})` : ""}`);
		failed++;
		continue;
	}
	const exe = JSON.parse(exeText);
	const out = [];
	diff(browser, exe, "", out);
	const h = browser.headline ?? {};
	const summary = `${h.skill ?? "?"}, ${Math.round(h.dps ?? 0).toLocaleString("en-US")} DPS, ${Math.round(h.ehp ?? 0).toLocaleString("en-US")} EHP`;
	if (out.length === 0) {
		console.log(`PASS ${name}: identical (${summary})`);
		continue;
	}
	failed++;
	console.log(`FAIL ${name}: ${out.length} difference(s) (${summary})`);
	for (const line of out.slice(0, SHOW)) console.log(`  ${line}`);
	if (out.length > SHOW) console.log(`  ... and ${out.length - SHOW} more`);
}

console.log(failed === 0 ? `All ${builds.length} builds match the exe` : `${failed} of ${builds.length} builds differ`);
process.exit(failed === 0 ? 0 : 1);
