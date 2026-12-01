// The PoB worker's loader (plans/web-app.md section 6): starts worker.ts when a page needs
// numbers, queues calls to it, and unloads it after IDLE_MS with nothing to do, as the exe's
// PoB does today (log-api/src/pob.rs). A worker that crashes, or a call with no answer
// within CALL_MS, fails its pending calls; the next call starts a new worker.

import type { Call, Info, Reply } from "./worker";

export type Answer = { json: string; ms: number; info: Info };

/**
 * A main skill pick, as the exe's Pick (log-api/src/pob.rs): the active skill's granted
 * effect id; group label and 1-based group and skill positions break ties; part, minion
 * and minion skill by their labels in PoB's controls.
 */
export type Pick = {
	id: string;
	label?: string | null;
	group?: number | null;
	skill?: number | null;
	part?: string | null;
	minion?: string | null;
	minionSkill?: string | null;
};

const IDLE_MS = 10 * 60 * 1000;
// Longest one call may take: a cold start in Firefox plus a Glorious Vanity download.
const CALL_MS = 3 * 60 * 1000;

type Pending = { resolve(answer: Answer): void; reject(error: Error): void };

export class PobEngine {
	private worker: Worker | undefined;
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private idle: ReturnType<typeof setTimeout> | undefined;
	private stuck: ReturnType<typeof setTimeout> | undefined;
	private readonly idleMs: number;

	constructor(idleMs = IDLE_MS) {
		this.idleMs = idleMs;
	}

	/** Starts PoB without calculating anything (the cold start, on its own). */
	warm(): Promise<Answer> {
		return this.call("warm", []);
	}

	/**
	 * The bridge's stats for a build (host_stats): the default loadout without a loadout,
	 * PoB's own main skill without a pick.
	 */
	stats(xml: string, loadout?: string | null, pick?: Pick): Promise<Answer> {
		return this.call("host_stats", [
			xml,
			loadout ?? null,
			pick?.id ?? null,
			pick?.label ?? null,
			pick?.group ?? null,
			pick?.skill ?? null,
			pick?.part ?? null,
			pick?.minion ?? null,
			pick?.minionSkill ?? null,
		]);
	}

	/** The bridge's Compare answer for a build (host_compare). */
	compare(xml: string, loadout: string | null, full: boolean): Promise<Answer> {
		return this.call("host_compare", [xml, loadout, full, null, null, null, null, null, null, null]);
	}

	/** Stops the worker now if nothing is waiting on it. */
	unload(): void {
		if (this.pending.size > 0) return;
		clearTimeout(this.idle);
		this.worker?.terminate();
		this.worker = undefined;
	}

	/**
	 * A bridge function by name (host_stats, host_compare) with its arguments. `signal`:
	 * aborted before PoB starts it, the worker skips it (it fails "Cancelled").
	 */
	call(fn: string, args: unknown[], signal?: AbortSignal): Promise<Answer> {
		clearTimeout(this.idle);
		const worker = this.start();
		const id = this.nextId++;
		signal?.addEventListener(
			"abort",
			() => {
				if (this.worker === worker && this.pending.has(id)) {
					const cancel: Call = { id: 0, fn: "cancel", args: [id] };
					worker.postMessage(cancel);
				}
			},
			{ once: true },
		);
		return new Promise<Answer>((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			const message: Call = { id, fn, args };
			worker.postMessage(message);
			this.watch();
		});
	}

	// A call that never answers (PoB stuck in a loop) stops the worker; the next call starts
	// a new one. Calls run one at a time, so the clock restarts with each answer.
	private watch(): void {
		clearTimeout(this.stuck);
		if (this.pending.size > 0) this.stuck = setTimeout(() => this.fail("PoB stopped. Retry."), CALL_MS);
	}

	private start(): Worker {
		if (this.worker) return this.worker;
		const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
		worker.onmessage = (event: MessageEvent<Reply>) => {
			const reply = event.data;
			const waiting = this.pending.get(reply.id);
			if (!waiting) return;
			this.pending.delete(reply.id);
			if (reply.ok) waiting.resolve({ json: reply.json, ms: reply.ms, info: reply.info });
			else waiting.reject(new Error(reply.error));
			this.watch();
			this.arm();
		};
		worker.onerror = (event) => {
			event.preventDefault();
			this.fail(event.message ? `PoB stopped. Retry. (${event.message})` : "PoB stopped. Retry.");
		};
		this.worker = worker;
		return worker;
	}

	private fail(message: string): void {
		clearTimeout(this.stuck);
		this.worker?.terminate();
		this.worker = undefined;
		for (const waiting of this.pending.values()) waiting.reject(new Error(message));
		this.pending.clear();
	}

	private arm(): void {
		clearTimeout(this.idle);
		if (this.pending.size === 0) this.idle = setTimeout(() => this.unload(), this.idleMs);
	}
}
