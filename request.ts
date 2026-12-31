import type { StartRequest } from "./contract.web.ts";
import { diag } from "./diagnostics.ts";

const lifetimeMs = 10000;
export function liveStart() {
	const start = Date.now();
	const clock = performance.now();
	return () => {
		const age = Date.now() - start;
		const elapsed = performance.now() - clock;
		return age >= 0 && age < lifetimeMs && elapsed >= 0 && elapsed < lifetimeMs;
	};
}
type Phase = "issued" | "decoding" | "decoded" | "fallback" | "prepared";
type Session = Partial<EventTarget> & { type?: string; state?: string };
export function session() {
	return (globalThis.navigator as (Navigator & { audioSession?: Session }) | undefined)?.audioSession;
}

export function startRequests(
	context: AudioContext,
	live: () => boolean,
	mutedPlayback?: () => AbortSignal | undefined,
) {
	let current:
		| {
				token: StartRequest;
				signal: AbortSignal;
				phase: Phase;
				primer: () => boolean;
				valid: () => boolean;
				close: (cancel: boolean) => void;
		  }
		| undefined;
	function cancel() {
		current?.close(true);
	}
	function requestStart(
		signal: AbortSignal,
		primerPaused = false,
		owner?: Window,
		switching?: HTMLAudioElement,
	): StartRequest | undefined {
		cancel();
		if (!(signal instanceof AbortSignal) || signal.aborted) return;
		const controller = new AbortController();
		const observing = new AbortController();
		const timely = liveStart();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const token: StartRequest = Object.freeze({
			signal: controller.signal,
			finish: () => consume(signal, token, "prepared"),
		});
		function close(abort: boolean) {
			if (current?.token !== token) return;
			current = undefined;
			clearTimeout(timer);
			observing.abort();
			if (abort) controller.abort();
		}
		const abort = () => close(true);
		try {
			const route = session();
			const mode = route?.type;
			const proof = mode === "playback" ? mutedPlayback?.() : undefined;
			const top = globalThis.navigator?.mediaSession;
			const media = owner ? owner.navigator.mediaSession : top;
			let paused = !switching && media?.playbackState === "paused" && primerPaused === true;
			function valid() {
				try {
					if (
						current?.token !== token ||
						signal.aborted ||
						!timely() ||
						!live() ||
						context.state !== "running" ||
						document.visibilityState !== "hidden" ||
						session() !== route ||
						top !== globalThis.navigator?.mediaSession ||
						(owner && owner.navigator.mediaSession !== media) ||
						(owner && owner !== window && top?.playbackState === "paused")
					)
						return false;
					if (route && (route.type !== mode || ("state" in route && route.state !== "active"))) return false;
					if (mode === "playback" && (!proof || proof.aborted || mutedPlayback?.() !== proof)) return false;
					if (media?.playbackState === "paused") return paused && (!switching || current.phase === "issued");
					paused = false;
					return true;
				} catch {
					return false;
				}
			}
			current = { token, signal, phase: "issued", valid, close, primer: () => paused };
			if (!valid()) {
				abort();
				return;
			}
			const options = { once: true, signal: observing.signal };
			signal.addEventListener("abort", abort, options);
			route?.addEventListener?.("statechange", abort, options);
			proof?.addEventListener("abort", abort, options);
			if (switching) {
				// Only the synchronous handoff may span the pause we cause ourselves.
				if (switching.paused || switching.ownerDocument.defaultView !== owner) {
					abort();
					return;
				}
				switching.pause();
				paused = switching.paused && media?.playbackState === "paused";
				if (!switching.paused || !valid()) {
					abort();
					return;
				}
			}
			timer = setTimeout(() => {
				if (current?.token !== token) return;
				diag("audio.request-start.timeout");
				abort();
			}, lifetimeMs);
			return token;
		} catch {
			abort();
			return;
		}
	}
	function match(signal: AbortSignal, token: object, phase: Phase) {
		const request = current;
		if (!request || request.token !== token || request.signal !== signal || request.phase !== phase) return;
		if (request.valid()) return request;
		request.close(true);
		return;
	}
	function move(signal: AbortSignal, token: object, from: Phase, to: Phase) {
		const request = match(signal, token, from);
		if (!request) return false;
		request.phase = to;
		return true;
	}
	function consume(signal: AbortSignal, token: object, phase: Phase) {
		const request = match(signal, token, phase);
		if (!request) return false;
		request.close(false);
		return true;
	}
	return {
		cancel,
		primer: (token: object) => current?.token === token && current.primer(),
		requestStart,
		decode: (signal: AbortSignal, token: object) => move(signal, token, "issued", "decoding"),
		decoded: (signal: AbortSignal, token: object) => move(signal, token, "decoding", "decoded"),
		failed(signal: AbortSignal, token: object, encoding: boolean) {
			const request = match(signal, token, "decoding");
			if (!request) return;
			if (encoding) request.phase = "fallback";
			else request.close(true);
		},
		play: (signal: AbortSignal, token: object) => consume(signal, token, "decoded"),
		prepared: (signal: AbortSignal, token: object) =>
			move(signal, token, "issued", "prepared") || move(signal, token, "fallback", "prepared"),
	};
}
