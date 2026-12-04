// Step 1 prototype page (/pob-test.html): runs the PoB worker in this browser on a pasted
// code or the League page's builds, and shows the timings and memory the plan's targets
// use. Time picks walks every loadout and skill pick of one build (the pasted one, else the
// largest League page build once Run all has run) for the plan's "every loadout and skill
// pick" target: total time and the size the results cache would store. With ?auto, runs
// every sample on load (and with &picks, then times the largest one's picks) and leaves the
// results in window.pobResults and body[data-done] (CI's browser test reads them).

import { type Answer, type Pick, PobEngine } from "./engine";

type Row = {
	build: string;
	ok: boolean;
	error?: string;
	firstMs?: number;
	againMs?: number;
	loadouts?: number;
	loadoutAvgMs?: number;
	loadoutMaxMs?: number;
	skill?: string;
	dps?: number;
	life?: number;
	ehp?: number;
	heapMb?: number;
	luaMb?: number;
	restarts?: number;
	fresh?: number;
	/** Loadouts times the default loadout's skills: how many picks Time picks would walk, roughly. */
	size?: number;
};

type PickRow = {
	build: string;
	ok: boolean;
	error?: string;
	loadouts?: number;
	/** Picks calculated: every loadout's every skill, part, minion and minion skill. */
	picks?: number;
	totalMs?: number;
	avgMs?: number;
	maxMs?: number;
	slowest?: string;
	/** What the results cache would store for all of them, and for the largest one. */
	storedBytes?: number;
	largestBytes?: number;
	/** The same, each result gzip-compressed (as the cache stores them). */
	storedGzBytes?: number;
	largestGzBytes?: number;
	/** Picks PoB didn't find in their loadout, and calls that failed. */
	missing?: number;
	failed?: number;
	heapMb?: number;
	fresh?: number;
};

type Headline = { skill?: string; dps?: number; life?: number; ehp?: number };

// host_stats' `skill` (pob-host.lua skillState): PoB's main skill controls. Lists are
// labels; selections are 1-based positions in them.
type SkillState = {
	picked?: boolean | null;
	id?: string;
	label?: string;
	groups?: string[];
	groupSkills?: string[][];
	group?: number;
	/** The main skill's position in its group (PoB's mainSkill control). */
	skill?: number | null;
	parts?: string[];
	part?: number | null;
	minions?: string[];
	minion?: number | null;
	minionSkills?: string[];
	minionSkill?: number | null;
};

type Stats = {
	headline?: Headline;
	loadout?: string;
	loadouts?: string[];
	skill?: SkillState;
	[field: string]: unknown;
};

// What the results cache keeps per loadout and pick (plans/web-app.md section 3,
// `results`): stats, tree extras and Build health, labels included. Not what comes from
// the code alone (gear, passives, sets and lists).
const STORED = ["headline", "rows", "treeExtras", "health", "skill", "warnings"];

const engine = new PobEngine();
const codeBox = document.querySelector<HTMLTextAreaElement>("#code")!;
const status = document.querySelector<HTMLElement>("#status")!;
const table = document.querySelector<HTMLTableSectionElement>("#rows")!;
const pickTable = document.querySelector<HTMLTableSectionElement>("#picks")!;
const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
const results: { coldMs?: number; rows: Row[]; picks: PickRow[]; agent: string } = {
	rows: [],
	picks: [],
	agent: navigator.userAgent,
};
(window as unknown as { pobResults: typeof results }).pobResults = results;
// The League page builds Run all calculated, with how many picks each has (loadouts times
// skills), so Time picks can take the largest.
const samples: { name: string; code: string; size: number }[] = [];
const encoder = new TextEncoder();

async function decode(code: string): Promise<string> {
	const text = code.trim();
	if (text.startsWith("<")) return text;
	const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
	return new Response(stream).text();
}

const num = (n: number | undefined) => (n === undefined ? "" : Math.round(n).toLocaleString("en-US"));
const mb = (bytes: number | undefined) => (bytes === undefined ? "" : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const kb = (bytes: number | undefined) => (bytes === undefined ? "" : `${num(bytes / 1024)} KB`);

function addRow(body: HTMLTableSectionElement, cells: string[], span: number): void {
	const tr = document.createElement("tr");
	for (const text of cells) {
		const td = document.createElement("td");
		td.textContent = text;
		tr.append(td);
	}
	if (cells.length === 2) tr.lastElementChild!.setAttribute("colspan", String(span));
	body.append(tr);
}

function show(row: Row): void {
	addRow(
		table,
		row.ok
			? [
					row.build,
					`${num(row.firstMs)} ms`,
					`${num(row.againMs)} ms`,
					row.loadouts ? `${row.loadouts}: avg ${num(row.loadoutAvgMs)} ms, max ${num(row.loadoutMaxMs)} ms` : "",
					row.skill ?? "",
					num(row.dps),
					num(row.life),
					num(row.ehp),
					`${num(row.heapMb)} MB`,
					num(row.restarts),
					num(row.fresh),
				]
			: [row.build, `Not calculated: ${row.error}`],
		10,
	);
}

function showPicks(row: PickRow): void {
	addRow(
		pickTable,
		row.ok
			? [
					row.build,
					num(row.loadouts),
					num(row.picks),
					`${((row.totalMs ?? 0) / 1000).toFixed(1)} s`,
					`${num(row.avgMs)} ms`,
					`${num(row.maxMs)} ms (${row.slowest ?? ""})`,
					`${mb(row.storedBytes)} (gzip ${row.storedGzBytes === undefined ? "-" : `${(row.storedGzBytes / 1024 / 1024).toFixed(2)} MB`})`,
					`${kb(row.largestBytes)} (gzip ${kb(row.largestGzBytes)})`,
					num(row.missing),
					num(row.failed),
					`${num(row.heapMb)} MB`,
					num(row.fresh),
				]
			: [row.build, `Not calculated: ${row.error}`],
		11,
	);
}

async function timed(run: () => Promise<Answer>): Promise<[Answer, number]> {
	const started = performance.now();
	const answer = await run();
	return [answer, performance.now() - started];
}

async function calculate(build: string, code: string): Promise<Row> {
	if (!code.trim()) return { build, ok: false, error: "No code" };
	try {
		let xml: string;
		try {
			xml = await decode(code);
		} catch {
			return { build, ok: false, error: "Not a PoB code" };
		}
		const [first, firstMs] = await timed(() => engine.stats(xml));
		const [, againMs] = await timed(() => engine.stats(xml));
		const data = JSON.parse(first.json) as Stats;
		// Every other loadout once: the "each further calculation" timing.
		const times: number[] = [];
		let last = first;
		for (const loadout of data.loadouts ?? []) {
			if (loadout === data.loadout) continue;
			const [answer, ms] = await timed(() => engine.stats(xml, loadout));
			times.push(ms);
			last = answer;
		}
		const h = data.headline ?? {};
		return {
			build,
			ok: true,
			firstMs,
			againMs,
			loadouts: times.length,
			loadoutAvgMs: times.length ? times.reduce((a, b) => a + b, 0) / times.length : undefined,
			loadoutMaxMs: times.length ? Math.max(...times) : undefined,
			skill: h.skill,
			dps: h.dps,
			life: h.life,
			ehp: h.ehp,
			heapMb: last.info.heapMb,
			luaMb: last.info.luaMb,
			restarts: last.info.restarts,
			fresh: last.info.fresh,
			size: Math.max(1, data.loadouts?.length ?? 0) * (data.skill?.groupSkills ?? []).flat().length,
		};
	} catch (err) {
		return { build, ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

const storedBody = (data: Stats) =>
	encoder.encode(JSON.stringify(Object.fromEntries(STORED.map((field) => [field, data[field] ?? null]))));

// A result's size gzip-compressed in the browser (CompressionStream), as the cache stores it.
async function gzipSize(body: Uint8Array<ArrayBuffer>): Promise<number> {
	const stream = new Blob([body]).stream().pipeThrough(new CompressionStream("gzip"));
	return (await new Response(stream).arrayBuffer()).byteLength;
}

// Every loadout's every skill pick, as someone opening each one in turn would have them
// calculated: each active skill of each socket group, and for each of those every other
// skill part, minion and minion skill (each on the skill's saved choices otherwise). The
// loadout's own default is one of them.
async function everyPick(build: string, code: string): Promise<PickRow> {
	if (!code.trim()) return { build, ok: false, error: "No code. Paste one or run all." };
	let xml: string;
	try {
		xml = await decode(code);
	} catch {
		return { build, ok: false, error: "Not a PoB code" };
	}
	const times: { ms: number; label: string }[] = [];
	let stored = 0;
	let largest = 0;
	// Compressed after the walk, so compressing doesn't count in the pick times.
	const bodies: Uint8Array<ArrayBuffer>[] = [];
	let missing = 0;
	let failed = 0;
	let firstError: string | undefined;
	let last: Answer | undefined;
	// Fresh runtimes during the walk: the worker's count, which starts again at 0 when the
	// engine replaces the worker (a stuck or crashed call), and that replacement too.
	let fresh = 0;
	let lastFresh: number | undefined;
	const note = (answer: Answer) => {
		const now = answer.info.fresh;
		if (lastFresh !== undefined) fresh += now >= lastFresh ? now - lastFresh : 1 + now;
		lastFresh = now;
		last = answer;
	};
	const count = (data: Stats, ms: number, label: string) => {
		times.push({ ms, label });
		const body = storedBody(data);
		bodies.push(body);
		stored += body.length;
		largest = Math.max(largest, body.length);
	};

	// Whether PoB calculated what was asked: applyPick reports a skill it found even when
	// the group then shows another skill, or prefers an enabled group with the same gem, and
	// never reports a part, minion or minion skill it didn't apply.
	const applied = (pick: Pick, s: SkillState) =>
		s.picked !== false &&
		s.id === pick.id &&
		(!pick.group || s.group === pick.group) &&
		(!pick.part || s.parts?.[(s.part ?? 0) - 1] === pick.part) &&
		(!pick.minion || s.minions?.[(s.minion ?? 0) - 1] === pick.minion) &&
		(!pick.minionSkill || s.minionSkills?.[(s.minionSkill ?? 0) - 1] === pick.minionSkill);

	// One calculation; undefined when it failed or PoB calculated something else (counted
	// as missing: that's a pick counted already, or none).
	// `at`: for a part, minion or minion skill, its position too, as labels can repeat.
	const one = async (
		loadout: string | null,
		pick: Pick | undefined,
		label: string,
		at?: (s: SkillState) => boolean,
	): Promise<Stats | undefined> => {
		status.textContent = `Calculating pick ${times.length + 1}`;
		let answer: Answer;
		let ms: number;
		let data: Stats;
		try {
			[answer, ms] = await timed(() => engine.stats(xml, loadout, pick));
			data = JSON.parse(answer.json) as Stats;
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			failed++;
			firstError ??= `${label}: ${message}`;
			// The engine replaced the worker (engine.ts): the new one counts from 0 again.
			if (message.startsWith("PoB stopped")) {
				fresh++;
				lastFresh = 0;
			}
			return undefined;
		}
		note(answer);
		if (pick && (!applied(pick, data.skill ?? {}) || (at && !at(data.skill ?? {})))) {
			missing++;
			return undefined;
		}
		count(data, ms, label);
		return data;
	};

	// The skill's other parts, minions and minion skills. "<...>" entries are PoB's
	// placeholders ("<No spectres in build>"), not choices.
	const variants = async (loadout: string | null, pick: Pick, data: Stats, label: string) => {
		const s = data.skill ?? {};
		// [label, 1-based position] of each entry but the selected one.
		const others = (list: string[] | undefined, selected: number | null | undefined) =>
			(list ?? [])
				.map((entry, i) => [entry, i + 1] as const)
				.filter(([entry, n]) => n !== selected && !entry.startsWith("<"));
		for (const [part, n] of others(s.parts, s.part))
			await one(loadout, { ...pick, part }, `${label}, ${part}`, (a) => a.part === n);
		for (const [minion, n] of others(s.minions, s.minion))
			await one(loadout, { ...pick, minion }, `${label}, ${minion}`, (a) => a.minion === n);
		for (const [minionSkill, n] of others(s.minionSkills, s.minionSkill))
			await one(loadout, { ...pick, minionSkill }, `${label}, ${minionSkill}`, (a) => a.minionSkill === n);
	};

	// PoB's own pick on the saved loadout first: it lists the loadouts.
	let first: Stats;
	let firstMs: number;
	try {
		const [answer, ms] = await timed(() => engine.stats(xml));
		note(answer);
		first = JSON.parse(answer.json) as Stats;
		firstMs = ms;
	} catch (err) {
		return { build, ok: false, error: err instanceof Error ? err.message : String(err) };
	}
	const loadouts: (string | null)[] = first.loadouts?.length ? first.loadouts : [null];
	// Counted once it's a loadout's own pick (not when its sets match no loadout).
	const firstIs = (loadout: string | null) => loadout === null || loadout === first.loadout;

	for (const loadout of loadouts) {
		const name = loadout ?? "Default";
		let data: Stats | undefined;
		if (firstIs(loadout)) {
			data = first;
			count(first, firstMs, `${name}: PoB's pick`);
		} else {
			data = await one(loadout, undefined, `${name}: PoB's pick`);
		}
		if (!data) continue;
		const s = data.skill ?? {};
		const groupSkills = s.groupSkills ?? [];
		// The main skill's position in its group: PoB's own selection (a group can hold the
		// same skill twice), else where its id is; groupSkills lists the same skills.
		const position = s.id && s.group ? (s.skill ?? (groupSkills[s.group - 1] ?? []).indexOf(s.id) + 1) : 0;
		if (s.id && s.group) {
			const own: Pick = { id: s.id, label: s.label, group: s.group, skill: position > 0 ? position : null };
			await variants(loadout, own, data, `${name}: ${s.id}`);
		}
		for (const [g, ids] of groupSkills.entries()) {
			for (const [i, id] of ids.entries()) {
				// "": a skill with no granted effect, which PoB can't pick.
				if (!id || (g + 1 === s.group && i + 1 === position)) continue;
				const pick: Pick = { id, label: s.groups?.[g] ?? null, group: g + 1, skill: i + 1 };
				const label = `${name}: ${id}`;
				const answer = await one(loadout, pick, label);
				if (answer) await variants(loadout, pick, answer, label);
			}
		}
	}

	if (times.length === 0) return { build, ok: false, error: firstError ?? "No picks calculated" };
	const total = times.reduce((sum, t) => sum + t.ms, 0);
	const slowest = times.reduce((a, b) => (b.ms > a.ms ? b : a));
	// One at a time (about 300 at once would hold tens of MB); a failure leaves the sizes
	// out instead of losing the walk's timings.
	status.textContent = "Compressing results";
	let gz: number[] | undefined = [];
	try {
		for (const body of bodies) gz.push(await gzipSize(body));
	} catch {
		gz = undefined;
	}
	return {
		build,
		ok: true,
		loadouts: loadouts.length,
		picks: times.length,
		totalMs: total,
		avgMs: total / times.length,
		maxMs: slowest.ms,
		slowest: slowest.label,
		storedBytes: stored,
		largestBytes: largest,
		storedGzBytes: gz?.reduce((sum, n) => sum + n, 0),
		largestGzBytes: gz && Math.max(...gz),
		missing,
		failed,
		error: firstError,
		heapMb: last?.info.heapMb,
		fresh,
	};
}

async function busy(work: () => Promise<void>): Promise<void> {
	for (const button of buttons) button.disabled = true;
	try {
		await work();
	} catch (err) {
		status.textContent = `Stopped: ${err instanceof Error ? err.message : String(err)}`;
	} finally {
		for (const button of buttons) button.disabled = false;
	}
}

async function cold(): Promise<void> {
	if (results.coldMs !== undefined) return;
	status.textContent = "Loading PoB";
	const [, ms] = await timed(() => engine.warm());
	results.coldMs = ms;
	document.querySelector("#cold")!.textContent = `Start: ${num(ms)} ms`;
}

async function runAll(): Promise<void> {
	await cold();
	const names = (await (await fetch("/pob/samples/index.json")).json()) as string[];
	samples.length = 0;
	for (const name of names) {
		status.textContent = `Calculating ${name}`;
		const code = await (await fetch(`/pob/samples/${name}`)).text();
		const row = await calculate(name.replace(/\.txt$/, ""), code);
		results.rows.push(row);
		show(row);
		if (row.ok && row.size) samples.push({ name: row.build, code, size: row.size });
	}
	status.textContent = "Done";
}

// The pasted build, else the League page build with the most picks.
async function timePicks(): Promise<void> {
	await cold();
	const pasted = codeBox.value.trim();
	const largest = samples.reduce<(typeof samples)[number] | undefined>((a, b) => (!a || b.size > a.size ? b : a), undefined);
	const [build, code] = pasted ? ["Pasted", pasted] : largest ? [largest.name, largest.code] : ["Pasted", ""];
	const row = await everyPick(build, code);
	results.picks.push(row);
	showPicks(row);
	status.textContent = "Done";
}

document.querySelector("#calc")!.addEventListener("click", () =>
	busy(async () => {
		await cold();
		status.textContent = "Calculating";
		const row = await calculate("Pasted", codeBox.value);
		results.rows.push(row);
		show(row);
		status.textContent = "Done";
	}),
);
document.querySelector("#all")!.addEventListener("click", () => busy(runAll));
document.querySelector("#picks-run")!.addEventListener("click", () => busy(timePicks));
document.querySelector("#agent")!.textContent = navigator.userAgent;

const query = new URLSearchParams(location.search);
if (query.has("auto")) {
	busy(async () => {
		await runAll();
		if (query.has("picks")) await timePicks();
	}).finally(() => {
		document.body.dataset.done = "1";
	});
}
