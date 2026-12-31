import type { OutputLease } from "./contract.web.ts";
import type { DeviceHub } from "./devices.ts";
import { sessionInterrupted } from "./hold.ts";

export interface VoiceSystem {
	background?(signal: AbortSignal, current: () => boolean, handback?: () => void): void;
	begin(): void;
	capture(constraints: MediaTrackConstraints): Promise<MediaStream>;
	context(): AudioContext;
	destination(context: AudioContext): AudioNode;
	resume(context: AudioContext): Promise<void>;
	close(context: AudioContext): void;
	attach(
		context: AudioContext,
		mutedPlayback?: () => AbortSignal | undefined,
		mutedSession?: () => object | undefined,
	): void;
	idle?(): AbortSignal | undefined;
	attached(): AbortSignal | undefined;
	beforeResume(explicit: boolean): boolean;
}

const inactive = () => new DOMException("Audio session unavailable", "InvalidStateError");

export class AudioMix {
	#context?: AudioContext;
	#references = 0;
	acquire() {
		if (!this.#context) this.#context = new AudioContext();
		if (this.#context.state === "closed") throw inactive();
		this.#references++;
		return this.#context;
	}
	retain(context: AudioContext, signal: AbortSignal) {
		signal.throwIfAborted();
		if (context !== this.#context) throw inactive();
		this.acquire();
		signal.addEventListener("abort", () => this.release(context), { once: true });
	}
	release(context: AudioContext) {
		if (context !== this.#context || --this.#references) return;
		this.#context = undefined;
		if (context.state !== "closed") void context.close().catch(() => {});
	}
}

export function voiceSystem(
	signal: AbortSignal,
	current: () => boolean,
	mix: AudioMix,
	start: () => OutputLease | undefined,
	devices?: DeviceHub,
): VoiceSystem {
	let lease: OutputLease | undefined;
	let owned: AudioContext | undefined;
	let references = 0;
	const tracks = new Set<MediaStreamTrack>();
	const check = (context?: AudioContext) => {
		if (signal.aborted || !current() || (context && owned !== context)) throw inactive();
	};
	function close(context: AudioContext) {
		if (owned !== context) return;
		if (!--references) owned = undefined;
		mix.release(context);
	}
	signal.addEventListener(
		"abort",
		() => {
			for (const track of tracks) track.stop();
			tracks.clear();
			lease?.cancel();
			lease = undefined;
			while (owned) close(owned);
		},
		{ once: true },
	);
	return {
		begin() {
			check();
			lease ??= start();
		},
		background(interval, valid, handback) {
			lease?.background?.(interval, () => !signal.aborted && current() && valid(), handback);
		},
		async capture(constraints) {
			check();
			const output = devices?.restoringOutput;
			let checkSpeaker: (() => void) | undefined;
			if (output) {
				owned = mix.acquire();
				references++;
				try {
					checkSpeaker = await output(owned, signal);
					check();
					checkSpeaker();
				} catch (error) {
					if (owned) close(owned);
					throw error;
				}
			}
			const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
			try {
				check();
				checkSpeaker?.();
			} catch (error) {
				for (const track of stream.getTracks()) track.stop();
				throw error;
			}
			for (const track of tracks) if (track.readyState === "ended") tracks.delete(track);
			for (const track of stream.getTracks()) tracks.add(track);
			return stream;
		},
		context() {
			check();
			owned = mix.acquire();
			references++;
			return owned;
		},
		destination(context) {
			check(context);
			return context.destination;
		},
		async resume(context) {
			check(context);
			if (sessionInterrupted() || String(context.state) === "interrupted") throw inactive();
			if (context.state !== "running") await context.resume();
		},
		close,
		attach(context, mutedPlayback, mutedSession) {
			check(context);
			lease?.attach(context, mutedPlayback, mutedSession);
			devices?.duplex(context, signal, current);
		},
		idle: () => lease?.idle,
		attached: () => lease?.attached?.(),
		beforeResume: (explicit) => !signal.aborted && current() && (lease?.beforeResume(explicit) ?? true),
	};
}
