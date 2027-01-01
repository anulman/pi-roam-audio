export const gapLifetimeMs = 30000;

export interface Continuity {
	readonly state: "live" | "held" | "closed";
	subscribe(listener: () => void): () => void;
}
export interface Monitor {
	pageIndependent?(): boolean;
	check(): boolean;
	hold(): boolean;
	verify(signal?: AbortSignal): Promise<boolean>;
	release(): void;
}
export class Quarantine {
	#state: Continuity["state"] = "live";
	#listeners = new Set<() => void>();
	readonly view: Continuity;
	#proof?: Monitor;
	#timer?: ReturnType<typeof setTimeout>;
	#until = 0;
	#checking?: AbortController;
	constructor(end: () => void) {
		this.#end = end;
		const self = this;
		this.view = Object.freeze({
			get state() {
				return self.#state;
			},
			subscribe: (listener: () => void) => {
				this.#listeners.add(listener);
				return () => {
					this.#listeners.delete(listener);
				};
			},
		});
	}
	readonly #end: () => void;
	#notify() {
		for (const fn of [...this.#listeners]) fn();
	}
	close() {
		if (this.#state === "closed") return;
		this.interrupt();
		clearTimeout(this.#timer);
		this.#state = "closed";
		this.#proof = undefined;
		this.#notify();
		this.#listeners.clear();
	}
	hold(proof: Monitor, mode: "page" | "session" = "session") {
		if (this.#state !== "live") return false;
		this.#state = "held";
		this.#proof = proof;
		this.#until = mode === "page" ? Infinity : Date.now() + gapLifetimeMs;
		if (mode === "session") this.#timer = setTimeout(this.#end, gapLifetimeMs);
		try {
			if (!proof.check() || !proof.hold() || !proof.check()) return false;
			this.#notify();
			return true;
		} catch {
			return false;
		}
	}
	interrupt() {
		const previous = this.#checking;
		this.#checking = undefined;
		previous?.abort();
	}
	async reconnect(fresh: () => Promise<boolean>) {
		const proof = this.#proof;
		if (!proof || this.#checking) return;
		const check = new AbortController();
		this.#checking = check;
		const { signal } = check;
		try {
			const authorized =
				proof.check() && (await fresh()) && !signal.aborted && proof.check() && (await proof.verify(signal));
			if (signal.aborted) return;
			if (!authorized || Date.now() >= this.#until || !proof.check()) return this.#end();
			clearTimeout(this.#timer);
			this.#proof = undefined;
			this.#checking = undefined;
			proof.release();
			if (this.#state === "closed") return;
			this.#state = "live";
			this.#notify();
		} catch {
			if (!signal.aborted) this.#end();
		}
	}
}
