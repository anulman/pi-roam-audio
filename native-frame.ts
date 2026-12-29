import { captureDiagnostics, diag } from "./diagnostics.ts";
import type { MediaFile } from "./driver-contract.ts";
import { audio as plugin } from "./plugin.ts";
import type { StreamHello, StreamInfo } from "./stream-worker.ts";

const path = plugin.route("stream/frame");
const page = 256 * 1024;
const burst = page * 8;
// A FLAC seek can probe the tail and several frame boundaries before time advances.
const seekBurst = page * 32;
const stallMs = 12000;

export class RangeBudget {
	#credit = burst;
	#last = 0;
	#waiters = new Set<() => void>();
	#tail = page;
	#serial = Promise.resolve();
	#file: MediaFile;
	#size = 0;
	async size(signal: AbortSignal) {
		const length = this.#file.size === 0 ? await this.#file.length?.(signal) : this.#file.size;
		signal.throwIfAborted();
		if (!length || !Number.isSafeInteger(length) || length < 1 || (this.#size && length !== this.#size))
			throw Error("Invalid media size");
		this.#size = length;
		return length;
	}
	constructor(file: MediaFile) {
		this.#file = file;
		this.#size = file.size;
	}
	advance(position: number, duration: number, seek = false) {
		if (!Number.isFinite(position) || position < 0 || !Number.isFinite(duration) || duration <= 0) return;
		const rate = Math.max(256 * 1024, (2 * this.#size) / duration);
		this.#credit = seek
			? seekBurst
			: Math.min(Math.max(burst, this.#credit), this.#credit + Math.max(0, position - this.#last) * rate);
		this.#last = position;
		for (const wake of this.#waiters) wake();
	}
	async read(at: number, n: number, signal: AbortSignal) {
		signal.throwIfAborted();
		if (!Number.isSafeInteger(at) || !Number.isSafeInteger(n) || at < 0 || n <= 0 || n > page || at + n > this.#size)
			throw Error("Invalid media range");
		// AVFoundation probes the end of WAV files before playback can return any credit.
		// A waiting prefetch must not hold the provider queue ahead of that probe.
		while (this.#credit < n) {
			if (at + n === this.#size && this.#tail >= n) {
				this.#tail -= n;
				this.#credit += n;
				break;
			}
			await new Promise<void>((ok) => {
				const wake = () => {
					signal.removeEventListener("abort", wake);
					this.#waiters.delete(wake);
					ok();
				};
				this.#waiters.add(wake);
				signal.addEventListener("abort", wake, { once: true });
			});
			signal.throwIfAborted();
		}
		this.#credit -= n;
		const read = this.#serial.then(async () => {
			signal.throwIfAborted();
			const bytes = await this.#file.read(at, n, signal);
			signal.throwIfAborted();
			if (bytes.byteLength !== n) throw Error("Short media range");
			if (!(bytes instanceof Uint8Array)) throw Error("Invalid media bytes");
			return bytes.buffer instanceof ArrayBuffer && bytes.buffer.byteLength === n ? bytes : new Uint8Array(bytes);
		});
		this.#serial = read.then(
			() => {},
			() => {},
		);
		return read;
	}
}

export class NativeFrame {
	#frame: HTMLIFrameElement;
	#worker?: ServiceWorkerContainer;
	#release?: () => void;
	#script?: string;
	#closed = false;
	#trace = captureDiagnostics();
	#alive = new AbortController();
	#loaded = Promise.withResolvers<boolean>();
	#ready = Promise.withResolvers<boolean>();
	readonly loaded = this.#loaded.promise;
	readonly ready = this.#ready.promise;
	readonly signal = this.#alive.signal;
	static create() {
		if (
			typeof document === "undefined" ||
			!document.body ||
			!globalThis.navigator?.serviceWorker ||
			!navigator.locks ||
			!window.isSecureContext
		)
			return;
		try {
			return new NativeFrame();
		} catch {
			return;
		}
	}
	private constructor() {
		const frame = document.createElement("iframe");
		this.#frame = frame;
		diag("audio.stream.mount");
		frame.hidden = true;
		frame.title = "Audio";
		frame.src = path;
		frame.addEventListener(
			"load",
			() =>
				void this.#setup().catch(() => {
					this.#trace("audio.stream.fail");
					this.dispose();
				}),
			{ once: true },
		);
		document.body.append(frame);
	}
	async #setup() {
		const view = this.#frame.contentWindow;
		if (!view || view.location.href !== new URL(path, location.href).href || this.#closed) return this.dispose();
		this.#loaded.resolve(true);
		view.addEventListener("pagehide", () => this.dispose(), { once: true, signal: this.signal });
		const sw = view.navigator.serviceWorker;
		const script = new URL("bridge.js", view.location.href).href;
		const key = `audio:${script}`;
		await navigator.locks.request(key, { mode: "shared" }, async () => {
			if (this.#closed) return;
			const owner = navigator.serviceWorker;
			await owner.register(script);
			this.#trace("audio.stream.registered");
			if (!this.#closed) {
				this.#script = script;
				this.#worker = sw;
				const control = () => {
					if (sw.controller?.scriptURL === script) this.#ready.resolve(true);
				};
				sw.addEventListener("controllerchange", control, { signal: this.signal });
				control();
				await new Promise<void>((release) => {
					this.#release = release;
				});
			}
		});
		await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
			if (!lock) return;
			const reg = await navigator.serviceWorker.getRegistration(path);
			if (reg?.scope !== new URL("./", script).href) return;
			const active = reg.installing ?? reg.waiting ?? reg.active;
			if (active?.scriptURL === script) await reg.unregister();
		});
	}
	createAudio() {
		const view = this.#frame.contentWindow;
		if (this.#closed || !view || view.location.href !== new URL(path, location.href).href) return;
		return view.document.createElement("audio");
	}
	open(file: MediaFile, signal: AbortSignal, audio: HTMLAudioElement, failed: () => void) {
		const worker = this.#worker,
			view = this.#frame.contentWindow;
		if (
			this.#closed ||
			signal.aborted ||
			!worker?.controller ||
			!view ||
			view.document !== audio.ownerDocument ||
			worker.controller.scriptURL !== this.#script
		) {
			diag("audio.stream.deny");
			throw Error("Audio frame unavailable");
		}
		diag("audio.stream.open");
		const trace = captureDiagnostics();
		let first = true;
		const key = `item/${crypto.randomUUID()}`;
		const budget = new RangeBudget(file);
		const progress = () => budget.advance(audio.currentTime, audio.duration);
		let deadline: ReturnType<typeof setTimeout> | undefined;
		const settled = () => {
			clearTimeout(deadline);
		};
		const seek = () => {
			diag("audio.stream.seek");
			settled();
			budget.advance(audio.currentTime, audio.duration, true);
			deadline = setTimeout(() => {
				if (!signal.aborted && audio.seeking) failed();
			}, stallMs);
		};
		const ports = new Set<() => void>();
		const controller = worker.controller;
		const shutdown = this.signal;
		async function serve(event: MessageEvent<StreamHello>) {
			const port = event.ports[0];
			if (
				!port ||
				event.ports.length !== 1 ||
				event.source !== controller ||
				event.origin !== location.origin ||
				worker?.controller !== controller
			)
				return;
			if (event.data?.protocol !== "pi-audio/1" || event.data.key !== key || signal.aborted || shutdown.aborted) {
				port.postMessage(null);
				port.close();
				return;
			}
			if (ports.size >= 4) ports.values().next().value?.();
			const stop = new AbortController();
			const close = () => {
				if (stop.signal.aborted) return;
				stop.abort();
				ports.delete(close);
				port.postMessage(null);
				port.close();
			};
			ports.add(close);
			port.onmessage = close;
			port.onmessageerror = close;
			let pending = false;
			try {
				const size = await budget.size(stop.signal);
				if (stop.signal.aborted) return;
				port.postMessage({ protocol: "pi-audio/1", size, mime: file.mime } satisfies StreamInfo);
			} catch {
				return close();
			}
			port.onmessage = async ({ data }) => {
				if (pending || !Array.isArray(data) || data.length !== 2) return close();
				pending = true;
				try {
					const bytes = await budget.read(data[0], data[1], stop.signal);
					if (!stop.signal.aborted) {
						port.postMessage(bytes, [bytes.buffer]);
						if (first) {
							first = false;
							trace("audio.stream.serve");
						}
					}
				} catch {
					close();
				} finally {
					pending = false;
				}
			};
		}
		worker.addEventListener("message", serve);
		worker.addEventListener("controllerchange", lost);
		audio.addEventListener("timeupdate", progress);
		audio.addEventListener("seeking", seek);
		audio.addEventListener("seeked", settled);
		function lost() {
			if (worker?.controller !== controller) {
				cleanup();
				failed();
			}
		}
		function cleanup() {
			shutdown.removeEventListener("abort", cleanup);
			signal.removeEventListener("abort", cleanup);
			worker?.removeEventListener("message", serve);
			worker?.removeEventListener("controllerchange", lost);
			audio.removeEventListener("timeupdate", progress);
			audio.removeEventListener("seeking", seek);
			audio.removeEventListener("seeked", settled);
			settled();
			for (const close of ports) close();
		}
		signal.addEventListener("abort", cleanup, { once: true });
		shutdown.addEventListener("abort", cleanup, { once: true });
		return new URL(key, view.location.href).href;
	}
	dispose() {
		if (this.#closed) return;
		this.#closed = true;
		diag("audio.stream.release");
		this.#loaded.resolve(false);
		this.#ready.resolve(false);
		this.#alive.abort();
		this.#frame.remove();
		this.#release?.();
	}
}
