import type { MediaFile } from "./driver-contract.ts";
import { Playlist, type StreamStage } from "./mse.ts";
export type MediaInput = string | MediaSourceHandle;
export class Top {
	readonly #alive = new AbortController();
	readonly signal = this.#alive.signal;
	readonly queue = new Playlist();
	static create() {
		if (typeof document !== "undefined" && document.body && window.top === window) return new Top();
	}
	#probe?: HTMLAudioElement;
	#formats = new Map<string, boolean>();
	supports(mime: string, source: "blob" | "range") {
		if (this.signal.aborted) return false;
		const key = `${source}:${mime}`;
		const cached = this.#formats.get(key);
		if (cached !== undefined) return cached;
		let supported: boolean;
		if (source === "range") supported = this.queue.supports(mime);
		else {
			this.#probe ??= document.createElement("audio");
			supported = !!this.#probe.canPlayType(mime);
		}
		this.#formats.set(key, supported);
		return supported;
	}
	createAudio() {
		if (!this.signal.aborted) return document.createElement("audio");
	}

	open(
		file: MediaFile,
		signal: AbortSignal,
		audio: HTMLAudioElement,
		failed: () => void,
		stage: (name: StreamStage) => void = () => {},
		initial = 0,
	): MediaInput | Promise<string> {
		this.signal.throwIfAborted();
		signal.throwIfAborted();
		if (audio.ownerDocument !== document) throw Error("Wrong playback document");
		if (file.blob) {
			const lifetime = AbortSignal.any([signal, this.signal]);
			const publish = (blob: Blob) => {
				lifetime.throwIfAborted();
				if (
					!(blob instanceof Blob) ||
					!blob.size ||
					(file.size && file.size !== blob.size) ||
					audio.ownerDocument !== document
				)
					throw Error("Invalid media blob");
				const url = URL.createObjectURL(blob);
				lifetime.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
				return url;
			};
			const result = file.blob(lifetime);
			return result instanceof Blob ? publish(result) : result.then(publish);
		}
		return this.queue.open(file, AbortSignal.any([signal, this.signal]), audio, failed, stage, initial);
	}
	dispose() {
		this.queue.prepareWorker(false);
		this.queue.select();
		this.#alive.abort();
	}
}
