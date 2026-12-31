import { diag, refill as trace } from "./diagnostics.ts";
import type { MediaFile, Selection } from "./driver-contract.ts";
import { compressed } from "./mse-compressed.ts";
import { nativeCue, silenceStart, WorkerStandby } from "./mse-host.ts";
import { codec, Demand, pump, type StreamStage } from "./mse-pump.ts";
import { type Chunk, raw } from "./mse-read.ts";
import { openRange, waveMime } from "./mse-wave.ts";
import { rolling } from "./mse-window.ts";

export type { StreamStage } from "./mse-pump.ts";
export class UnsupportedStream extends Error {}

const managed = () => (window as Window & { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
function rangeType(mime: string) {
	return (
		mime === "audio/flac" || mime === waveMime || (compressed(mime) && typeof OfflineAudioContext !== "undefined")
	);
}
function engine(mime: string) {
	if (!rangeType(mime)) return;
	for (const type of [globalThis.MediaSource, managed()]) if (type?.isTypeSupported(codec)) return type;
}
class Slot {
	readonly file: MediaFile;
	readonly live = new AbortController();
	#first?: Chunk;
	#warm?: AbortController;
	#initial?: Promise<Chunk>;
	#tried = false;
	constructor(file: MediaFile) {
		this.file = file;
	}
	async #head(signal: AbortSignal, warm = false) {
		const reader = raw(this.file, 0, signal, warm ? "warm" : "current");
		try {
			const result = await reader.read();
			signal.throwIfAborted();
			if (result.done) throw Error("Empty provider");
			this.#first = result.value;
			return result.value;
		} finally {
			await reader.cancel().catch(() => {});
		}
	}
	warm() {
		if (!this.file.size || this.#first || this.#tried || this.live.signal.aborted) return;
		this.#tried = true;
		const warm = new AbortController();
		this.#warm = warm;
		const signal = AbortSignal.any([warm.signal, this.live.signal]);
		const attempt = this.#head(signal, true);
		this.#initial = attempt;
		void attempt
			.catch(() => {})
			.finally(() => {
				if (this.#initial === attempt) this.#initial = undefined;
			});
	}
	park() {
		if (this.#warm) {
			this.#warm.abort();
			this.#warm = undefined;
			this.#initial = undefined;
			this.#tried = !!this.#first;
		}
	}
	async header(signal: AbortSignal) {
		const previous = this.#initial;
		if (previous) {
			trace("audio.slot.waiting");
			const warm = this.#warm;
			const cancel = () => {
				if (this.#warm === warm) this.park();
			};
			signal.addEventListener("abort", cancel, { once: true });
			try {
				await previous;
			} finally {
				signal.removeEventListener("abort", cancel);
			}
		}
		signal.throwIfAborted();
		if (this.#first) trace("audio.slot.promoted");
		return this.#first ?? (await this.#head(signal));
	}
}

export class Playlist extends Demand {
	supports(mime: string) {
		return !!engine(mime);
	}
	readonly inline = typeof window !== "undefined" && !!managed();

	#standby = new WorkerStandby();
	prepareWorker(active = true) {
		const type = active && engine("audio/flac");
		if (!type) this.#standby.clear();
		else this.#standby.prepare(type, type === managed());
	}
	#current?: MediaFile;
	#slots = new Map<MediaFile, Slot>();

	quarantine(held: boolean) {
		this.held = held;
		if (!held) this.dispatchEvent(new Event("resume"));
		if (held) {
			this.playing(false);
			this.dispatchEvent(new Event("hold"));
		}
	}
	#playing = false;
	select(items?: Selection) {
		const current = items?.current;
		if (current !== this.#current) {
			if (current && !current.blob && rangeType(current.mime)) this.prepareWorker();
			this.#playing = false;
			this.#current = current;
		}
		const files: (MediaFile | undefined)[] = [current, items?.next, items?.previous].filter(
			(file) => file === current || file?.mime === "audio/flac",
		);
		for (const [file, slot] of this.#slots)
			if (!files.includes(file)) {
				slot.live.abort();
				this.#slots.delete(file);
			}
		for (const file of files)
			if (file?.size && !file.blob && rangeType(file.mime) && !this.#slots.has(file))
				this.#slots.set(file, new Slot(file));
		this.playing(this.#playing);
	}
	playing(active: boolean) {
		this.#playing = active;
		// A named replacement has no queue neighbor. Its synchronous open cannot wait for a new worker.
		const current = this.#current;
		if (active && !this.held && current && !current.blob && rangeType(current.mime)) this.prepareWorker();
		for (const [file, slot] of this.#slots)
			if (file !== this.#current) {
				if (active && !this.held && file.available?.() !== false) {
					this.prepareWorker();
					slot.warm();
				} else slot.park();
			}
	}
	open(
		file: MediaFile,
		signal: AbortSignal,
		audio: HTMLAudioElement,
		failed: () => void,
		stage: (name: StreamStage) => void,
		initial = 0,
	) {
		const type = engine(file.mime);
		if (!type) throw new UnsupportedStream();
		const slot = this.#slots.get(file) ?? new Slot(file);
		const life = AbortSignal.any([slot.live.signal, signal]);
		const local = type === managed() && !audio.hasAttribute("disableremoteplayback");
		if (local) {
			audio.setAttribute("disableremoteplayback", "");
			life.addEventListener("abort", () => audio.removeAttribute("disableremoteplayback"), { once: true });
		}
		const worker = this.#standby.take(file.mime);
		if (worker) {
			const stream = worker.attach(slot, audio, life, failed, stage, this, initial, this.inline);
			if (stream) return stream;
		}
		diag(type === managed() ? "audio.stream.page-managed" : "audio.stream.page");
		const source = new type();
		for (const event of ["startstreaming", "endstreaming"] as const)
			source.addEventListener(event, () => trace(`audio.mms.${event}`), { signal: life });
		const url = URL.createObjectURL(source);
		life.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
		source.addEventListener("sourceclose", failed, { once: true, signal: life });
		source.addEventListener(
			"sourceopen",
			() => {
				const level = this.inline ? () => this.gain : undefined;
				let consumed = 0;
				let cue: ReturnType<typeof nativeCue> | undefined;
				void pump(
					source,
					{
						audio,
						consumed: () => consumed,
						available: () => slot.file.available?.() !== false,
						promote: async () => {
							const header = await slot.header(life);
							return openRange(rolling(slot.file, header, life, audio, this), header, life, level);
						},
						silence: (restoring) => silenceStart(audio, life, restoring),
						cue: (end) => {
							if (end === undefined) consumed = 0;
							cue ??= nativeCue(audio, this, life, (at) => {
								consumed = at;
								audio.dispatchEvent(new Event("cue"));
							});
							cue(end);
						},
					},
					life,
					failed,
					stage,
					level,
					this,
					initial,
				).catch(() => {
					if (!life.aborted) failed();
				});
			},
			{ once: true, signal: life },
		);
		return url;
	}
}
