// Step 1 prototype page (/pob-test.html): runs the PoB worker in this browser on a pasted
// code or the League page's builds, and shows the timings and memory the plan's targets
// use. With ?auto, runs every sample on load and leaves the results in window.pobResults
// and body[data-done] (CI's browser test reads them).

import { type Answer, PobEngine } from "./engine";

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
};

type Headline = { skill?: string; dps?: number; life?: number; ehp?: number };

const engine = new PobEngine();
const codeBox = document.querySelector<HTMLTextAreaElement>("#code")!;
const status = document.querySelector<HTMLElement>("#status")!;
const table = document.querySelector<HTMLTableSectionElement>("#rows")!;
const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
const results: { coldMs?: number; rows: Row[]; agent: string } = { rows: [], agent: navigator.userAgent };
(window as unknown as { pobResults: typeof results }).pobResults = results;

async function decode(code: string): Promise<string> {
	const text = code.trim();
	if (text.startsWith("<")) return text;
	const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
	return new Response(stream).text();
}

const num = (n: number | undefined) => (n === undefined ? "" : Math.round(n).toLocaleString("en-US"));

function show(row: Row): void {
	const tr = document.createElement("tr");
	const cells = row.ok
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
		: [row.build, `Not calculated: ${row.error}`];
	for (const text of cells) {
		const td = document.createElement("td");
		td.textContent = text;
		tr.append(td);
	}
	if (!row.ok) tr.lastElementChild!.setAttribute("colspan", "10");
	table.append(tr);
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
		const data = JSON.parse(first.json) as { headline?: Headline; loadout?: string; loadouts?: string[] };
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
		};
	} catch (err) {
		return { build, ok: false, error: err instanceof Error ? err.message : String(err) };
	}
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
	for (const name of names) {
		status.textContent = `Calculating ${name}`;
		const code = await (await fetch(`/pob/samples/${name}`)).text();
		const row = await calculate(name.replace(/\.txt$/, ""), code);
		results.rows.push(row);
		show(row);
	}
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
document.querySelector("#agent")!.textContent = navigator.userAgent;

if (new URLSearchParams(location.search).has("auto")) {
	busy(runAll).finally(() => {
		document.body.dataset.done = "1";
	});
}
