import type { OutputLoss } from "./contract.web.ts";

function session() {
	return (
		globalThis.navigator as
			| (Navigator & { audioSession?: Partial<EventTarget> & { type?: string; state?: string } })
			| undefined
	)?.audioSession;
}
export function sessionInterrupted() {
	try {
		return session()?.state === "interrupted";
	} catch {
		return true;
	}
}
export function systemPaused() {
	try {
		return sessionInterrupted() || globalThis.navigator?.mediaSession?.playbackState === "paused";
	} catch {
		return true;
	}
}
const transitionMs = 1000;
const returnGraceMs = 150;
const holdMs = 12000;
const driftSeconds = 0.25;

export function followOutput(
	context: AudioContext,
	holding: (value: boolean) => void,
	stop: (reason: OutputLoss) => void,
	mutedPlayback?: () => AbortSignal | undefined,
) {
	let hiddenAt = -Infinity,
		returnedAt = -Infinity;
	let pending: { start: number; clock: number; timer: ReturnType<typeof setTimeout> } | undefined;
	let heldSession: ReturnType<typeof session>;
	let playback: AbortSignal | undefined;
	function validSession() {
		try {
			if (!heldSession || heldSession !== session() || heldSession.state !== "active") return false;
			return playback
				? heldSession.type === "playback" && !playback.aborted && mutedPlayback?.() === playback
				: heldSession.type === "play-and-record";
		} catch {
			return false;
		}
	}
	function sessionChanged() {
		if (heldSession && (!validSession() || systemPaused())) end("interrupted");
	}
	function clear() {
		try {
			heldSession?.removeEventListener?.("statechange", sessionChanged);
			playback?.removeEventListener("abort", sessionChanged);
		} catch {}
		heldSession = playback = undefined;
		clearTimeout(pending?.timer);
		pending = undefined;
		hiddenAt = returnedAt = -Infinity;
	}
	function end(reason: OutputLoss) {
		clear();
		stop(reason);
		return false;
	}
	function check(tap = false): boolean {
		const state: string = context.state;
		if (state === "closed") return end("closed");
		if (!pending && state === "running") return true;
		if (tap || systemPaused() || (heldSession && !validSession())) return end("interrupted");
		if (state !== "suspended" && state !== "running" && state !== "interrupted") return end("interrupted");
		const now = Date.now();
		const elapsed = now - hiddenAt;
		const interrupted = state === "interrupted" && !heldSession;
		if (!pending || interrupted) {
			if (
				elapsed < 0 ||
				elapsed >= holdMs ||
				(document.visibilityState === "hidden"
					? elapsed > transitionMs
					: now < returnedAt || now - returnedAt > returnGraceMs)
			)
				return end("interrupted");
		}
		if (interrupted) {
			// A playback preference alone doesn't establish that the provider owns this route.
			try {
				heldSession = session();
				if (heldSession?.type === "playback") playback = mutedPlayback?.();
				if (!heldSession || !validSession()) return end("interrupted");
				heldSession.addEventListener?.("statechange", sessionChanged);
				playback?.addEventListener("abort", sessionChanged);
			} catch {
				return end("interrupted");
			}
		}
		if (!pending) {
			pending = {
				start: hiddenAt,
				clock: context.currentTime,
				timer: setTimeout(() => end("timeout"), holdMs - elapsed),
			};
			holding(true);
			if (!pending) return false;
		}
		const hold = pending;
		if (now < hold.start || now - hold.start >= holdMs) return end("timeout");
		if (Math.abs(context.currentTime - hold.clock) > driftSeconds) return end("drift");
		if (state === "running") {
			clear();
			holding(false);
			return true;
		}
		return false;
	}
	return {
		clear,
		check,
		waiting: () => !!pending,
		visibility() {
			if (!pending) {
				if (document.visibilityState === "hidden" && (hiddenAt === -Infinity || returnedAt !== -Infinity)) {
					hiddenAt = Date.now();
					returnedAt = -Infinity;
				}
				if (document.visibilityState === "visible" && hiddenAt !== -Infinity && returnedAt === -Infinity)
					returnedAt = Date.now();
			}
			check();
		},
	};
}
