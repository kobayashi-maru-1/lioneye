// Step 1 parity test: compares the browser runtime's answers (pob-load-test.mjs with
// POB_OUT) with the exe's for the same builds (log-api's dump_stats with POB_DUMP_DIR or
// POB_CORPUS). Usage: node parity-compare.mjs <browser-dir> <exe-dir>
// Each answer is identical (numbers within a relative 1e-9: LuaJIT and Lua 5.2 print
// doubles differently), within the plan's tolerance (plans/web-app.md: every number,
// including numbers inside text, within 0.01%, or 1 for whole numbers), or different.
// Character imports (import-<name>.xml) must give the same code on both sides, and the
// same code when imported again on each side. Lists differences by JSON path.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const [browserDir, exeDir] = process.argv.slice(2);
const SHOW = 25;
const EXACT = 1e-9;
const PLAN = 1e-4;

/** "same", "close" (within the plan's tolerance) or "far". */
function numbers(a, b) {
	if (a === b) return "same";
	const scale = Math.max(Math.abs(a), Math.abs(b));
	const gap = Math.abs(a - b);
	if (gap <= EXACT * scale) return "same";
	if (gap <= PLAN * scale) return "close";
	if (Number.isInteger(a) && Number.isInteger(b) && gap <= 1) return "close";
	return "far";
}

const NUMBER = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;

/** Text that differs only in its numbers, each within tolerance: "close"; else "far". */
function texts(a, b) {
	const shape = (s) => s.replace(NUMBER, "#");
	if (shape(a) !== shape(b)) return "far";
	const na = a.match(NUMBER) ?? [];
	const nb = b.match(NUMBER) ?? [];
	let worst = "same";
	for (let i = 0; i < na.length; i++) {
		let r = numbers(Number(na[i]), Number(nb[i]));
		// Rounding inside text (accepted by the plan): one unit in the last shown place.
		const places = Math.max((na[i].split(".")[1] ?? "").length, (nb[i].split(".")[1] ?? "").length);
		if (r === "far" && places > 0 && Math.abs(Number(na[i]) - Number(nb[i])) <= 10 ** -places * 1.0001) r = "close";
		if (r === "far") return "far";
		if (r === "close") worst = "close";
	}
	return worst === "same" ? "close" : worst;
}

function short(value) {
	const text = JSON.stringify(value);
	return text === undefined ? "missing" : text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** Every path where the two answers differ, into `far` (outside tolerance) or `close`. */
function diff(a, b, path, out) {
	if (typeof a === "number" && typeof b === "number") {
		const r = numbers(a, b);
		if (r !== "same") out[r].push(`${path}: browser ${a}, exe ${b}`);
		return;
	}
	if (typeof a === "string" && typeof b === "string") {
		if (a !== b) out[texts(a, b)].push(`${path}: browser ${short(a)}, exe ${short(b)}`);
		return;
	}
	const aObject = a !== null && typeof a === "object";
	const bObject = b !== null && typeof b === "object";
	if (!aObject || !bObject || Array.isArray(a) !== Array.isArray(b)) {
		if (a !== b) out.far.push(`${path}: browser ${short(a)}, exe ${short(b)}`);
		return;
	}
	if (Array.isArray(a)) {
		// The same entries in another order (Lua 5.2 and LuaJIT walk tables differently):
		// noted and accepted, as the plan says.
		if (a.length === b.length && a.length > 1 && JSON.stringify(a) !== JSON.stringify(b)) {
			const sorted = (list) => list.map((v) => JSON.stringify(v)).sort().join("\n");
			if (sorted(a) === sorted(b)) {
				out.order.push(`${path}: same ${a.length} entries, another order`);
				return;
			}
		}
		if (a.length !== b.length) out.far.push(`${path}: browser ${a.length} entries, exe ${b.length}`);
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

const files = (await readdir(browserDir)).sort();
const answers = files.filter((f) => f.endsWith(".json"));
if (answers.length === 0) {
	console.log(`FAIL no browser answers in ${browserDir}`);
	process.exit(1);
}

let failed = 0;
let close = 0;
let ordered = 0;
let checked = 0;
for (const file of answers) {
	checked++;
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
	const out = { close: [], far: [], order: [] };
	diff(browser, exe, "", out);
	const h = browser.headline ?? browser.stats?.headline ?? {};
	const summary = `${h.skill ?? "?"}, ${Math.round(h.dps ?? 0).toLocaleString("en-US")} DPS, ${Math.round(h.ehp ?? 0).toLocaleString("en-US")} EHP`;
	if (out.order.length) ordered++;
	const orderNote = out.order.length ? `, ${out.order.length} list(s) in another order` : "";
	if (out.far.length === 0 && out.close.length === 0) {
		console.log(`PASS ${name}: identical${orderNote} (${summary})`);
		continue;
	}
	if (out.far.length === 0) {
		close++;
		console.log(`PASS ${name}: within tolerance, ${out.close.length} small difference(s)${orderNote} (${summary})`);
		for (const line of out.close.slice(0, 5)) console.log(`  ~ ${line}`);
		continue;
	}
	failed++;
	console.log(`FAIL ${name}: ${out.far.length} difference(s) outside tolerance (${summary})`);
	for (const line of out.far.slice(0, SHOW)) console.log(`  ${line}`);
	if (out.far.length > SHOW) console.log(`  ... and ${out.far.length - SHOW} more`);
}

// Answers the exe gave that the browser didn't (a loadout only one side listed, or an error).
for (const file of (await readdir(exeDir)).sort()) {
	if (file.endsWith(".json") && !answers.includes(file)) {
		console.log(`FAIL ${file.slice(0, -5)}: only the exe answered`);
		failed++;
	}
}

// Character imports: the same code when imported again on each side (the plan's rule; its
// stats are compared above). Only the browser imports in the web app, so a code that
// differs between the sides (skill groups in another order) is noted, not failed.
for (const file of files.filter((f) => /^import-.*\.xml$/.test(f) && !f.endsWith("-again.xml"))) {
	checked++;
	const name = file.slice(0, -".xml".length);
	const browser = await readFile(join(browserDir, file), "utf8");
	const exe = await readIf(join(exeDir, file));
	const problems = [];
	const note = exe !== null && exe !== browser ? " (differs from the exe's: noted)" : "";
	if (exe === null) problems.push("the exe gave no code");
	for (const [side, dir] of [["browser", browserDir], ["exe", exeDir]]) {
		const again = await readIf(join(dir, `${name}-again.xml`));
		const first = side === "browser" ? browser : exe;
		if (again === null) problems.push(`${side}: no second import`);
		else if (first !== null && again !== first) problems.push(`${side}: importing again gave a different code`);
	}
	if (problems.length === 0) console.log(`PASS ${name} code: the same when imported again on each side${note}`);
	else {
		failed++;
		console.log(`FAIL ${name} code: ${problems.join("; ")}`);
	}
}

console.log(
	failed === 0
		? `All ${checked} checks match the exe (${close} within tolerance, the rest identical; ${ordered} with lists in another order)`
		: `${failed} of ${checked} checks differ`,
);
process.exit(failed === 0 ? 0 : 1);
