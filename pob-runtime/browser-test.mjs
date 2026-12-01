// Step 1 browser test: opens /pob-test.html?auto in Chromium and Firefox (Playwright,
// headless), waits for every League page build to be calculated, and prints the timings.
// In Chromium it then times every loadout and skill pick of the largest build (&picks).
// Usage: node browser-test.mjs <base-url>   (run where the playwright package is installed)
// Fails when a build isn't calculated in a browser or a run doesn't finish.

import { chromium, firefox } from "playwright";

const base = process.argv[2] ?? "http://localhost:4173";
const num = (n) => (n === undefined || n === null ? "-" : Math.round(n).toLocaleString("en-US"));
let failed = 0;

// Chromium also times every loadout and skill pick of the largest build (&picks): the plan's
// timing targets bind Chromium-family browsers; Firefox only has to work.
for (const [name, type, extra] of [
	["Chromium", chromium, "&picks"],
	["Firefox", firefox, ""],
]) {
	const browser = await type.launch();
	const page = await browser.newPage();
	page.on("console", (msg) => {
		if (msg.type() === "error") console.log(`  [${name} console] ${msg.text()}`);
	});
	page.on("pageerror", (err) => console.log(`  [${name} page error] ${err.message}`));
	const started = Date.now();
	await page.goto(`${base}/pob-test.html?auto${extra}`);
	// 15 minutes, so both browsers report inside the workflow step's 30. On a timeout, still
	// print what finished: the "run didn't finish" check below fails it.
	await page.waitForSelector("body[data-done]", { timeout: 15 * 60 * 1000 }).catch(() => {});
	const results = await page.evaluate(() => window.pobResults);
	const status = await page.textContent("#status");
	const samples = await page.evaluate(async () => (await (await fetch("/pob/samples/index.json")).json()).length);
	await browser.close();
	if (status !== "Done" || results.rows.length !== samples) {
		console.log(`FAIL ${name}: run didn't finish (${status}; ${results.rows.length} of ${samples} builds)`);
		failed++;
	}

	console.log(`${name}: ${results.agent}`);
	console.log(`  cold start ${num(results.coldMs)} ms; whole run ${num((Date.now() - started) / 1000)} s; ${status}`);
	for (const row of results.rows) {
		if (!row.ok) {
			console.log(`FAIL ${name} ${row.build}: ${row.error}`);
			failed++;
			continue;
		}
		const loadouts = row.loadouts
			? `, ${row.loadouts} other loadouts avg ${num(row.loadoutAvgMs)} ms max ${num(row.loadoutMaxMs)} ms`
			: "";
		console.log(
			`PASS ${name} ${row.build}: first ${num(row.firstMs)} ms, again ${num(row.againMs)} ms${loadouts}; ` +
				`${num(row.dps)} DPS, ${num(row.ehp)} EHP; memory ${num(row.heapMb)} MB (Lua ${num(row.luaMb)} MB); ` +
				`restarts ${row.restarts}, fresh runtimes ${row.fresh}`,
		);
	}
	if (extra && results.picks.length !== 1) {
		console.log(`FAIL ${name} every pick: didn't run`);
		failed++;
	}
	for (const pick of results.picks) {
		if (!pick.ok || pick.failed > 0) {
			console.log(`FAIL ${name} every pick of ${pick.build}: ${pick.error ?? `${pick.failed} calls failed`}`);
			failed++;
			continue;
		}
		// Reported against the plan's targets (about 2 minutes and 2 MB), not failed on:
		// CI's machines are slower than members' PCs.
		console.log(
			`PICKS ${name} ${pick.build}: ${pick.picks} picks over ${pick.loadouts} loadouts in ` +
				`${num(pick.totalMs / 1000)} s (avg ${num(pick.avgMs)} ms, slowest ${num(pick.maxMs)} ms: ${pick.slowest}); ` +
				`stored ${(pick.storedBytes / 1024 / 1024).toFixed(1)} MB (largest ${num(pick.largestBytes / 1024)} KB); ` +
				`${pick.missing} missing (not found, or PoB calculated another pick); ` +
				`memory ${num(pick.heapMb)} MB, fresh runtimes ${pick.fresh}`,
		);
	}
}

console.log(failed === 0 ? "All builds calculated in every browser" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
