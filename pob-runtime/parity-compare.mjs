// Step 1 parity test: compares the browser runtime's answers (pob-load-test.mjs with
// POB_OUT) with the exe's for the same builds (log-api's dump_stats with POB_DUMP_DIR or
// POB_CORPUS). Usage: node parity-compare.mjs <browser-dir> <exe-dir>
// Each answer is identical (numbers within a relative 1e-9: LuaJIT and Lua 5.2 print
// doubles differently), within the plan's tolerance (plans/web-app.md: every number,
// including numbers inside text, within 0.01%, or 1 for whole numbers; rounding in the last
// shown digit of text), or different. Lists with the same entries in another order are
// noted and accepted, except the skill lists (a pick names its group by position). A call
// that failed on either side fails. Character imports (import-<name>.xml) must give the
// same code when imported again on each side.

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

// Grouped thousands ("3,706") first, so a group is never read as a number of its own.
const NUMBER = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
const value = (text) => Number(text.replace(/,/g, ""));
const places = (text) => (text.split(".")[1] ?? "").length;

/** Text that differs only in its numbers, each within tolerance: "close"; else "far". */
function texts(a, b) {
	const shape = (s) => s.replace(NUMBER, "#");
	if (shape(a) !== shape(b)) return "far";
	const na = a.match(NUMBER) ?? [];
	const nb = b.match(NUMBER) ?? [];
	for (let i = 0; i < na.length; i++) {
		let r = numbers(value(na[i]), value(nb[i]));
		// Rounding inside text (accepted by the plan): one unit in the last shown place.
		const shown = Math.max(places(na[i]), places(nb[i]));
		if (r === "far" && shown > 0 && Math.abs(value(na[i]) - value(nb[i])) <= 10 ** -shown * 1.0001) r = "close";
		if (r === "far") return "far";
	}
	return "close";
}

function short(v) {
	const text = JSON.stringify(v);
	return text === undefined ? "missing" : text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/**
 * An entry as text that doesn't depend on the runtime: keys sorted (dkjson writes them in
 * pairs() order) and numbers to 10 significant digits.
 */
function canonical(v) {
	if (typeof v === "number") return Number.isFinite(v) ? String(Number(v.toPrecision(10))) : String(v);
	if (v === null || typeof v !== "object") return JSON.stringify(v);
	if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
	return `{${Object.keys(v)
		.sort()
		.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
		.join(",")}}`;
}

/** Every path where the two answers differ, into `far`, `close` or `order`. */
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
		// noted and accepted, as the plan says. Not the skill lists: a pick names its group
		// by position there.
		const meaningful = !out.importStats && /(^|\.)skills$|groupSkills/.test(path);
		if (!meaningful && a.length === b.length && a.length > 1) {
			const ca = a.map(canonical);
			const cb = b.map(canonical);
			if (ca.join("\n") !== cb.join("\n") && [...ca].sort().join("\n") === [...cb].sort().join("\n")) {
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
const exeFiles = (await readdir(exeDir)).sort();
// Every answer or error either side wrote, by name: a call that failed on both sides still
// counts, and fails.
const stem = (f) => f.replace(/\.error\.txt$/, "").replace(/\.json$/, "");
const names = [
	...new Set([...files, ...exeFiles].filter((f) => /\.(json|error\.txt)$/.test(f)).map(stem)),
].sort();
if (names.length === 0) {
	console.log(`FAIL no answers in ${browserDir} or ${exeDir}`);
	process.exit(1);
}

let failed = 0;
let close = 0;
let ordered = 0;
let checked = 0;
for (const name of names) {
	checked++;
	const browserText = await readIf(join(browserDir, `${name}.json`));
	const exeText = await readIf(join(exeDir, `${name}.json`));
	if (browserText === null || exeText === null) {
		const why = [];
		for (const [side, dir, text] of [
			["browser", browserDir, browserText],
			["exe", exeDir, exeText],
		]) {
			if (text !== null) continue;
			const error = await readIf(join(dir, `${name}.error.txt`));
			why.push(`${side} gave no answer${error ? ` (${error.trim().slice(0, 200)})` : ""}`);
		}
		console.log(`FAIL ${name}: ${why.join("; ")}`);
		failed++;
		continue;
	}
	const browser = JSON.parse(browserText);
	const exe = JSON.parse(exeText);
	// An imported build's skill groups follow its code, which may list them in another order
	// on each side (noted below): there the skill lists' order is accepted too.
	const out = { close: [], far: [], order: [], importStats: name.startsWith("import-") };
	diff(browser, exe, "", out);
	const h = browser.headline ?? browser.stats?.headline ?? {};
	const summary = `${h.skill ?? "?"}, ${Math.round(h.dps ?? 0).toLocaleString("en-US")} DPS, ${Math.round(h.ehp ?? 0).toLocaleString("en-US")} EHP`;
	if (out.order.length) ordered++;
	const orderNote = out.order.length ? `, ${out.order.length} list(s) in another order` : "";
	const showOrder = () => {
		for (const line of out.order.slice(0, 3)) console.log(`  order: ${line}`);
		if (out.order.length > 3) console.log(`  order: ... and ${out.order.length - 3} more`);
	};
	if (out.far.length === 0 && out.close.length === 0) {
		console.log(`PASS ${name}: identical${orderNote} (${summary})`);
		showOrder();
		continue;
	}
	if (out.far.length === 0) {
		close++;
		console.log(`PASS ${name}: within tolerance, ${out.close.length} small difference(s)${orderNote} (${summary})`);
		for (const line of out.close.slice(0, 5)) console.log(`  ~ ${line}`);
		showOrder();
		continue;
	}
	failed++;
	console.log(`FAIL ${name}: ${out.far.length} difference(s) outside tolerance (${summary})`);
	for (const line of out.far.slice(0, SHOW)) console.log(`  ${line}`);
	if (out.far.length > SHOW) console.log(`  ... and ${out.far.length - SHOW} more`);
}

// Character imports: the same code when imported again on each side (the plan's rule; its
// stats are compared above). Only the browser imports in the web app, so a code that differs
// between the sides (skill groups in another order) is noted, not failed.
const imports = [...new Set([...files, ...exeFiles])]
	.filter((f) => /^import-.*\.xml$/.test(f) && !f.endsWith("-again.xml"))
	.sort();
for (const file of imports) {
	checked++;
	const name = file.slice(0, -".xml".length);
	const browser = await readIf(join(browserDir, file));
	const exe = await readIf(join(exeDir, file));
	const problems = [];
	if (browser === null) problems.push("the browser gave no code");
	if (exe === null) problems.push("the exe gave no code");
	for (const [side, dir, first] of [
		["browser", browserDir, browser],
		["exe", exeDir, exe],
	]) {
		const again = await readIf(join(dir, `${name}-again.xml`));
		if (again === null) problems.push(`${side}: no second import`);
		else if (first !== null && again !== first) problems.push(`${side}: importing again gave a different code`);
	}
	const note = browser !== null && exe !== null && browser !== exe ? " (differs from the exe's: noted)" : "";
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
