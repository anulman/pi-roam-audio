import { captureDiagnostics, diag } from "./diagnostics.ts";
import type { MediaFile } from "./driver-contract.ts";
import { audio as plugin } from "./plugin.ts";
import { streamRange } from "./stream-range.ts";

export { RangeBudget } from "./stream-range.ts";

const path = plugin.route("stream/frame");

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
		return streamRange(
			worker,
			worker.controller,
			this.signal,
			view.location.href,
			"pi-audio/1",
			file,
			signal,
			audio,
			failed,
		);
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
