// Step 1 browser test: opens /pob-test.html?auto in Chromium and Firefox (Playwright,
// headless), waits for every League page build to be calculated, and prints the timings.
// Usage: node browser-test.mjs <base-url>   (run where the playwright package is installed)
// Fails when a build isn't calculated in a browser or a run doesn't finish.

import { chromium, firefox } from "playwright";

const base = process.argv[2] ?? "http://localhost:4173";
const num = (n) => (n === undefined || n === null ? "-" : Math.round(n).toLocaleString("en-US"));
let failed = 0;

for (const [name, type] of [
	["Chromium", chromium],
	["Firefox", firefox],
]) {
	const browser = await type.launch();
	const page = await browser.newPage();
	page.on("console", (msg) => {
		if (msg.type() === "error") console.log(`  [${name} console] ${msg.text()}`);
	});
	page.on("pageerror", (err) => console.log(`  [${name} page error] ${err.message}`));
	const started = Date.now();
	await page.goto(`${base}/pob-test.html?auto`);
	await page.waitForSelector("body[data-done]", { timeout: 15 * 60 * 1000 });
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
}

console.log(failed === 0 ? "All builds calculated in every browser" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
