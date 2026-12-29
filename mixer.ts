import { systemPaused } from "./hold.ts";
import { playbackLane } from "./lane.ts";
import type { OutputFrame, PlaybackLease, PlaybackSource } from "./mixer.web.ts";

/** Bounded one-shot playback. No callbacks receive Web Audio events, nodes or the supplied context. */
export function offerPlayback(context: AudioContext, grant: AbortSignal, finish: (lease: PlaybackLease) => void) {
	const rate = context.sampleRate;
	if (grant.aborted || !Number.isInteger(rate) || rate < 8000 || rate > 192000) return;
	const lifetime = new AbortController();
	const { signal } = lifetime;
	const live = new Set<() => void>();
	const issued = new WeakSet<OutputFrame>();
	const clock = () => Math.round(context.currentTime * rate);
	const visible = () => document.visibilityState === "visible";
	const current = () => !signal.aborted && !grant.aborted && context.state === "running" && !systemPaused();
	if (!current() || !visible()) return;
	function valid() {
		if (!current()) {
			revoke();
			return false;
		}
		return visible();
	}
	function at(frame: number) {
		const now = clock();
		if (
			!valid() ||
			!Number.isSafeInteger(now) ||
			!Number.isSafeInteger(frame) ||
			frame < now ||
			frame > now + 5 * rate
		)
			return;
		const stamp = Object.freeze({ frame, rate });
		issued.add(stamp);
		return stamp;
	}
	const future = (mark: OutputFrame) => issued.has(mark) && mark.frame >= clock() + 256;
	function revoke() {
		if (signal.aborted) return;
		lifetime.abort();
		for (const cut of live) cut();
		finish(lease);
	}
	function source(planes: readonly Float32Array[], sampleRate: number) {
		if (!valid() || sampleRate !== rate || live.size >= 4 || !Array.isArray(planes)) return;
		const channels = planes.length;
		if (channels !== 1 && channels !== 2) return;
		const length = planes[0]?.length;
		if (!length || !Number.isSafeInteger(length) || length > rate * 4) return;
		const buffer = context.createBuffer(channels, length, rate);
		for (let i = 0; i < channels; i++) {
			const data = planes[i];
			if (!(data instanceof Float32Array) || data.length !== length) return;
			const copy = buffer.getChannelData(i);
			copy.set(data);
			for (const value of copy) if (!Number.isFinite(value) || Math.abs(value) > 1) return;
		}
		if (!valid() || live.size >= 4) return;
		const lane = playbackLane(context, buffer);
		let started = false,
			changes = 0,
			last = -1;
		function cut() {
			if (live.delete(cut)) lane.laneDispose();
		}
		live.add(cut);
		return Object.freeze<PlaybackSource>({
			get active() {
				return live.has(cut);
			},
			cut,
			start(from, until) {
				if (!live.has(cut) || started || !valid() || !future(from)) return false;
				if (
					until !== undefined &&
					(!future(until) || until.frame <= from.frame || until.frame > from.frame + length)
				)
					return false;
				started = lane.laneStart(from.frame / rate, 0, cut, until ? until.frame / rate : undefined);
				if (!started) cut();
				return started;
			},
			gain(value, mark) {
				if (!live.has(cut) || !valid() || changes >= 64 || !Number.isFinite(value) || value < 0 || value > 1)
					return false;
				if (mark !== undefined && !future(mark)) return false;
				const frame = mark?.frame ?? clock();
				if (frame < last) return false;
				if (!lane.laneGain(value, frame / rate)) return false;
				last = frame;
				changes++;
				return true;
			},
		});
	}
	const lease: PlaybackLease = Object.freeze({ rate, at, now: () => at(clock()), source, revoke });
	function check() {
		if (!current()) revoke();
	}
	const options = { signal };
	try {
		grant.addEventListener("abort", revoke, options);
		context.addEventListener("statechange", check, options);
		window.addEventListener("pagehide", revoke, options);
		document.addEventListener("visibilitychange", check, options);
		(navigator as Navigator & { audioSession?: EventTarget }).audioSession?.addEventListener?.(
			"statechange",
			check,
			options,
		);
	} catch {
		lifetime.abort();
		return;
	}
	return lease;
}
