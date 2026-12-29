import type { AudioClient } from "./contract.web.ts";
import { sessionInterrupted } from "./hold.ts";
import { offerOutput } from "./lease.ts";

const windowMs = 10000;
export function createCoordinator(read: () => AudioClient | undefined) {
	let disposed = false;
	let current: { client: AudioClient; cancel: () => void } | undefined;
	const budget = { decoding: false };
	function client() {
		try {
			return disposed ? undefined : read();
		} catch {
			return undefined;
		}
	}
	function begin() {
		const target = client();
		if (
			!target ||
			current ||
			document.visibilityState !== "visible" ||
			sessionInterrupted() ||
			globalThis.navigator?.userActivation?.isActive === false
		)
			return;
		const started = Date.now();
		let token: boolean | string;
		let cleanup: (() => void) | undefined;
		let lease: ReturnType<typeof offerOutput> | undefined;
		let pending = true;
		let attached: AbortSignal | undefined;
		function finish() {
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", cancel);
			window.removeEventListener("pagehide", cancel);
			pending = false;
		}
		function cancel() {
			if (current !== attempt) return;
			current = undefined;
			finish();
			attached = undefined;
			lease?.revoke();
			lease = undefined;
			try {
				cleanup?.();
			} catch {
			} finally {
				cleanup = undefined;
			}
		}
		const attempt = { client: target, cancel };
		current = attempt;
		const timer = setTimeout(cancel, windowMs);
		document.addEventListener("visibilitychange", cancel);
		window.addEventListener("pagehide", cancel);
		try {
			token = target.prepare();
			if (!token || current !== attempt) {
				cancel();
				return;
			}
			cleanup = target.gesture?.();
			if (current !== attempt) {
				cleanup?.();
				return;
			}
		} catch {
			cancel();
			return;
		}
		return {
			cancel,
			attached: () => (attached?.aborted ? undefined : attached),
			beforeResume(explicit: boolean) {
				return lease?.beforeResume(explicit) ?? true;
			},
			attach(context: AudioContext, mutedPlayback?: () => AbortSignal | undefined) {
				if (!pending || current !== attempt) return;
				finish();
				try {
					const age = Date.now() - started;
					if (
						age < 0 ||
						age >= windowMs ||
						document.visibilityState !== "visible" ||
						sessionInterrupted() ||
						context.state === "closed" ||
						target !== client() ||
						target.prepare() !== token ||
						current !== attempt
					)
						return cancel();
					lease = offerOutput(
						context,
						target,
						budget,
						cancel,
						mutedPlayback,
						() => current === attempt && target === client(),
					);
					target.ready(lease.output);
					if (current === attempt) attached = lease.signal;
					cleanup = undefined;
				} catch {
					cancel();
				}
			},
		};
	}
	return {
		begin,
		changed() {
			if (current && current.client !== client()) current.cancel();
		},
		dispose() {
			disposed = true;
			current?.cancel();
		},
	};
}
