import type { PcmStream } from "./contract.web.ts";
import { sessionInterrupted } from "./hold.ts";

const windowSeconds = 6;
const seekTimeout = 10000;

export async function streamLane(
	context: AudioContext,
	input: PcmStream,
	offset: number,
	initial: AbortController,
	live: () => boolean,
	blocked: () => void,
	sharedGain?: GainNode,
) {
	const { sampleRate: rate, channels, frames } = input;
	const duration = frames / rate;
	if (
		!Number.isInteger(rate) ||
		rate < 8000 ||
		rate > 192000 ||
		(channels !== 1 && channels !== 2) ||
		!Number.isSafeInteger(frames) ||
		frames < 1 ||
		duration > 86400 ||
		!Number.isFinite(offset) ||
		offset < 0 ||
		offset >= duration
	)
		throw Error("Invalid PCM stream");
	const toFrame = (seconds: number) => Math.min(frames - 1, Math.floor(seconds * rate));
	async function pull(first: number, signal: AbortSignal) {
		const count = Math.min(rate, frames - first);
		signal.throwIfAborted();
		const planes = await input.read(first, count, signal);
		signal.throwIfAborted();
		if (!Array.isArray(planes) || planes.length !== channels) throw Error("Invalid PCM channel count");
		const buffer = context.createBuffer(channels, count, rate);
		for (let i = 0; i < channels; i++) {
			const data = planes[i];
			if (!(data instanceof Float32Array) || data.length !== count) throw Error("Invalid PCM frame count");
			const copy = buffer.getChannelData(i);
			copy.set(data);
			for (let j = 0; j < count; j++) if (!Number.isFinite(copy[j])) throw Error("Invalid PCM sample");
		}
		return buffer;
	}
	const first = toFrame(offset);
	let prepared: AudioBuffer | undefined = await pull(first, initial.signal);
	initial.signal.throwIfAborted();
	let gain = sharedGain;
	function output() {
		if (!gain) {
			gain = context.createGain();
			gain.connect(context.destination);
		}
		return gain;
	}
	let seek: { since: number; timer: ReturnType<typeof setTimeout> } | undefined;
	function cancelSeek() {
		if (seek) blocked();
	}
	function clearSeek() {
		if (!seek) return;
		clearTimeout(seek.timer);
		seek = undefined;
		document.removeEventListener("visibilitychange", cancelSeek);
	}

	const nodes = new Set<AudioBufferSourceNode>();
	let cursor = first,
		origin = first,
		start: number | undefined,
		reader = initial;
	let ended: (() => void) | undefined;
	let waiting = false,
		busy = false;
	function position() {
		return Math.min(
			cursor / rate,
			origin / rate + (start === undefined ? 0 : Math.max(0, context.currentTime - start)),
		);
	}
	function remove(node: AudioBufferSourceNode) {
		nodes.delete(node);
		node.onended = null;
		try {
			node.disconnect();
		} catch {}
	}
	function cut() {
		clearSeek();
		ended = undefined;
		prepared = undefined;
		waiting = false;
		busy = false;
		for (const node of nodes) {
			remove(node);
			try {
				node.stop();
			} catch {}
		}
		reader.abort();
	}
	function schedule(buffer: AudioBuffer) {
		if (!live() || context.state !== "running" || sessionInterrupted()) throw Error("Output lost");
		if (seek) {
			const age = Date.now() - seek.since;
			if (document.visibilityState !== "visible" || age < 0 || age >= seekTimeout) throw Error("Interrupted seek");
			clearSeek();
		}
		const node = context.createBufferSource();
		nodes.add(node);
		node.buffer = buffer;
		node.connect(output());
		const last = cursor + buffer.length === frames;
		node.onended = () => {
			if (!nodes.has(node)) return;
			remove(node);
			if (last) {
				const finish = ended;
				cut();
				finish?.();
			} else if (nodes.size === 0) blocked();
			else pump();
		};
		start ??= Math.ceil((context.currentTime + 0.025) * context.sampleRate) / context.sampleRate;
		const at = start + (cursor - origin) / rate;
		if (at < context.currentTime) throw Error("Stream underrun");
		node.start(at);
		cursor += buffer.length;
		// Rate conversion can otherwise render one extra sample into the next buffer.
		if (!last) node.stop(start + (cursor - origin) / rate);
	}
	function pump() {
		if (!ended || waiting || busy || cursor >= frames || nodes.size >= windowSeconds) return;
		const { signal } = reader;
		busy = true;
		void pull(cursor, signal)
			.then((buffer) => {
				if (signal.aborted) return;
				schedule(buffer);
				busy = false;
				pump();
			})
			.catch(() => {
				if (!signal.aborted) blocked();
			});
	}
	return {
		duration,
		gainNode: output,
		scheduled: () => nodes.size > 0,
		adopt() {
			sharedGain = undefined;
		},
		position,
		hold(value: boolean) {
			waiting = value;
			if (value) {
				if (seek) return blocked();
				busy = false;
				reader.abort();
			} else {
				reader = new AbortController();
				pump();
			}
		},
		laneCut: cut,
		laneDispose(keepGain = false) {
			cut();
			if (sharedGain || keepGain) return;
			try {
				gain?.disconnect();
			} catch {}
		},
		laneGain(value: number, time: number, smoothing = 0.012) {
			if (!Number.isFinite(value) || value < 0 || value > 1) return false;
			try {
				output().gain.setTargetAtTime(value, time, smoothing);
				return true;
			} catch {
				return false;
			}
		},
		laneStart(_at: number, seconds: number, finish: () => void) {
			origin = cursor = toFrame(seconds);
			start = undefined;
			const buffer = prepared;
			prepared = undefined;
			if (!buffer || origin !== first) {
				if (document.visibilityState !== "visible") {
					cut();
					return false;
				}
				reader.abort();
				reader = new AbortController();
			}
			ended = finish;
			try {
				if (buffer && origin === first) schedule(buffer);
				else {
					seek = { since: Date.now(), timer: setTimeout(cancelSeek, seekTimeout) };
					document.addEventListener("visibilitychange", cancelSeek);
				}
				if (sharedGain) queueMicrotask(pump);
				else pump();
				return true;
			} catch {
				cut();
				return false;
			}
		},
	};
}
