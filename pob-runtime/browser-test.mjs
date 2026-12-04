// Step 1 browser test: opens /pob-test.html?auto in Chromium and Firefox (Playwright,
// headless), waits for every League page build to be calculated, and prints the timings.
// In Chromium it then times every loadout and skill pick of the largest build (&picks).
// Usage: node browser-test.mjs <base-url>   (run where the playwright package is installed)
// Fails when a build isn't calculated in a browser or a run doesn't finish.
// First, in Chromium, the timeless jewel test (plans/web-app.md step 1, "Timeless jewel data").

import { chromium, firefox } from "playwright";

const base = process.argv[2] ?? "http://localhost:4173";
const num = (n) => (n === undefined || n === null ? "-" : Math.round(n).toLocaleString("en-US"));
let failed = 0;

// Timeless jewel data: a build with a timeless jewel (flicker-strike-slayer; PoB stops for
// its jewel file), calculated with jewel downloads failing, then allowed, then failing again
// on a new page (a new worker):
// 1. blocked: the calculation fails and Cache Storage holds no jewel file
// 2. allowed: the same page's next calculation works and the file is in Cache Storage
// 3. blocked, new page: it works from Cache Storage with no download
const JEWEL_BUILD = "flicker-strike-slayer.txt";
async function jewelTest() {
	const fail = (why) => {
		console.log(`FAIL Chromium timeless jewel data: ${why}`);
		failed++;
	};
	let browser;
	let context;
	let blocked = true;
	let blockedRequests = 0;
	let downloads = 0;
	const cached = (page) =>
		page.evaluate(async () => {
			let files = 0;
			for (const name of await caches.keys()) {
				if (name.startsWith("pob-jewels-")) files += (await (await caches.open(name)).keys()).length;
			}
			return files;
		});
	// One Calculate of the jewel build; its result row.
	const calculate = async (page) => {
		const before = await page.evaluate(() => window.pobResults.rows.length);
		await page.click("#calc");
		// A jewel build takes about 5 s here (plus about 4 s to start PoB).
		await page.waitForFunction((n) => window.pobResults.rows.length > n, before, { timeout: 2 * 60 * 1000 });
		return page.evaluate(() => window.pobResults.rows.at(-1));
	};
	const open = async () => {
		const page = await context.newPage();
		page.on("console", (msg) => {
			if (msg.type() === "error") console.log(`  [Chromium jewel console] ${msg.text()}`);
		});
		page.on("pageerror", (err) => console.log(`  [Chromium jewel page error] ${err.message}`));
		await page.goto(`${base}/pob-test.html`);
		const code = await page.evaluate(async (name) => (await fetch(`/pob/samples/${name}`)).text(), JEWEL_BUILD);
		await page.fill("#code", code);
		return page;
	};
	try {
		browser = await chromium.launch();
		context = await browser.newContext();
		// context.route also sees the dedicated worker's requests.
		await context.route("https://raw.githubusercontent.com/**/TimelessJewelData/**", (route) => {
			if (blocked) {
				blockedRequests++;
				return route.abort("internetdisconnected");
			}
			downloads++;
			return route.continue();
		});
		const page = await open();
		const first = await calculate(page);
		const afterFail = await cached(page);
		if (blockedRequests === 0) fail("the blocked download was never requested (route missed the worker)");
		else if (first.ok) fail("calculated with jewel downloads blocked");
		else if (!/^Jewel data not downloaded/.test(first.error ?? "")) fail(`blocked download gave "${first.error}"`);
		else if (afterFail !== 0) fail(`${afterFail} jewel files cached after a failed download`);
		else console.log(`PASS Chromium jewel download blocked: "${first.error}"; nothing cached`);

		blocked = false;
		const second = await calculate(page);
		const afterRetry = await cached(page);
		if (!second.ok) fail(`retry after the block failed: ${second.error}`);
		else if (downloads === 0 || afterRetry === 0) fail(`retry worked but cached ${afterRetry} files from ${downloads} downloads`);
		else console.log(`PASS Chromium jewel retry: ${num(second.dps)} DPS; ${downloads} downloads, ${afterRetry} cached`);
		await page.close();

		blocked = true;
		blockedRequests = 0;
		const fresh = await open();
		const third = await calculate(fresh);
		if (!third.ok) fail(`new page with downloads blocked failed: ${third.error}`);
		else if (blockedRequests > 0) fail(`new page downloaded ${blockedRequests} jewel files instead of using the cache`);
		else console.log(`PASS Chromium jewel from cache: new worker, no download, ${num(third.dps)} DPS`);
	} catch (err) {
		fail(err instanceof Error ? err.message : String(err));
	} finally {
		await browser?.close();
	}
}
await jewelTest();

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
	// 11 minutes, so the jewel test (at most about 6) and both browsers report inside the
	// workflow step's 30. On a timeout, still print what finished: the "run didn't finish"
	// check below fails it.
	await page.waitForSelector("body[data-done]", { timeout: 11 * 60 * 1000 }).catch(() => {});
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
				`stored ${(pick.storedBytes / 1024 / 1024).toFixed(1)} MB (largest ${num(pick.largestBytes / 1024)} KB), ` +
				(pick.storedGzBytes === undefined
					? "gzip not measured; "
					: `gzip ${(pick.storedGzBytes / 1024 / 1024).toFixed(2)} MB (largest ${num(pick.largestGzBytes / 1024)} KB); `) +
				`${pick.missing} missing (not found, or PoB calculated another pick); ` +
				`memory ${num(pick.heapMb)} MB, fresh runtimes ${pick.fresh}`,
		);
	}
}

console.log(failed === 0 ? "All builds calculated in every browser" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
