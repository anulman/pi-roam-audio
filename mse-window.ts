import type { MediaFile, ReadPurpose } from "./driver-contract.ts";
import { type Format, frameHeader, framePrefix } from "./mse-frame.ts";
import { header } from "./mse-mp3.ts";
import type { Demand } from "./mse-pump.ts";
import { type Chunk, type Horizon, page, type RangeInput } from "./mse-read.ts";

const capacity = 80;
type Block = { bytes: Chunk; last?: number };

// Only a sizing hint. Unlike playback this does not decode or trust a frame's payload.
function lastFrame(bytes: Chunk, format: Format) {
	let attempts = 0;
	for (let i = bytes.length - 6; i >= 0; i--) {
		if (!framePrefix(bytes, i, format)) continue;
		if (++attempts > 256) break;
		try {
			return frameHeader(bytes.subarray(i), format).start;
		} catch {}
	}
	return -1;
}

// Own only source bytes on the page, even when the decoder is in a worker. Never
// block an offline decode RPC behind a speculative download or transfer our copy.
export function rolling(
	file: MediaFile,
	head: Chunk,
	life: AbortSignal,
	audio: HTMLAudioElement,
	playlist: Demand,
): RangeInput {
	if (!file.windowLease || life.aborted) return file;
	let lease = file.windowLease();
	if (lease.signal.aborted) return file;
	let signal = AbortSignal.any([life, lease.signal]);
	const blocks = new Map<number, Block>([[0, { bytes: head }]]);
	let hint: Horizon | undefined;
	let pending: { offset: number; cancel: AbortController; result: Promise<Chunk> } | undefined;
	let demands = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let failed = false;
	const ready = () =>
		!signal.aborted &&
		!playlist.held &&
		!audio.paused &&
		!audio.ended &&
		!audio.seeking &&
		audio.playbackRate > 0 &&
		file.available?.() !== false &&
		lease.active();
	function stop() {
		clearTimeout(timer);
		timer = undefined;
		pending?.cancel.abort();
		pending = undefined;
	}
	function clear() {
		stop();
		blocks.clear();
		hint = undefined;
	}
	signal.addEventListener("abort", clear, { once: true });
	function resume() {
		if (!signal.aborted || !file.windowLease || playlist.held || file.available?.() === false) return;
		const fresh = file.windowLease();
		if (fresh.signal.aborted) return;
		lease = fresh;
		signal = AbortSignal.any([life, lease.signal]);
		signal.addEventListener("abort", clear, { once: true });
		failed = false;
	}
	playlist.addEventListener("resume", resume, { signal: life });
	audio.addEventListener("play", resume, { signal: life });
	playlist.addEventListener("hold", clear, { signal: life });
	audio.addEventListener("pause", stop, { signal: life });
	audio.addEventListener("ended", stop, { signal: life });
	audio.addEventListener(
		"seeking",
		() => {
			stop();
			hint = undefined;
			failed = false;
		},
		{ signal: life },
	);
	audio.addEventListener("ratechange", () => (audio.playbackRate ? schedule() : stop()), { signal: life });
	for (const event of ["playing", "seeked", "timeupdate"])
		audio.addEventListener(event, () => schedule(), { signal: life });
	function schedule() {
		if (!hint || failed || demands || pending || timer !== undefined || !ready()) return;
		timer = setTimeout(() => {
			timer = undefined;
			fill();
		}, 0);
	}
	function firstMissing(plan: Horizon) {
		const start = plan.offset - (plan.offset % page);
		let at = start;
		// MP3 packet lengths may change on every frame. Count across page boundaries.
		let packet = plan.offset,
			left = "packets" in plan ? plan.packets : 0;
		for (; at < file.size && at - start < capacity * page; at += page) {
			if ("end" in plan && at >= plan.end) return;
			const block = blocks.get(at);
			if (!block) return at;
			if ("format" in plan) {
				block.last ??= lastFrame(block.bytes, plan.format);
				if (block.last >= plan.target) return;
			} else if ("packets" in plan) {
				while (packet < at + page && packet < file.size) {
					const i = packet - at;
					let h = header(block.bytes, i);
					if (i + 4 > page) {
						const next = blocks.get(at + page);
						if (!next) return at + page < file.size ? at + page : undefined;
						const join = new Uint8Array(4);
						join.set(block.bytes.subarray(i));
						join.set(next.bytes.subarray(0, 4 - page + i), page - i);
						h = header(join, 0);
					}
					if (!h) return;
					packet += h.length;
					if (--left === 0)
						return packet + plan.probe > at + page && !blocks.has(at + page) && at + page < file.size
							? at + page
							: undefined;
				}
			}
		}
	}
	async function download(offset: number, stop: AbortSignal, purpose?: ReadPurpose) {
		stop.throwIfAborted();
		const length = Math.min(page, file.size - offset);
		const bytes = await file.read(offset, length, stop, purpose);
		stop.throwIfAborted();
		if (bytes.length !== length || file.available?.() === false) throw Error("Unavailable provider range");
		if (blocks.size >= capacity) {
			const keys = [...blocks.keys()];
			const oldest = Math.min(...keys);
			blocks.delete(oldest + page <= (hint?.offset ?? offset) ? oldest : Math.max(...keys));
		}
		failed = false;
		const copy = new Uint8Array(bytes);
		blocks.set(offset, { bytes: copy });
		return copy;
	}
	function fill() {
		if (!ready() || demands || pending || !hint) return;
		const offset = firstMissing(hint);
		if (offset === undefined) return;
		const cancel = new AbortController();
		const result = download(offset, AbortSignal.any([signal, cancel.signal]), "prefetch");
		const task = { offset, cancel, result };
		pending = task;
		void result
			.catch(() => {
				if (pending === task && !cancel.signal.aborted) failed = true;
			})
			.finally(() => {
				if (pending === task) {
					pending = undefined;
					schedule();
				}
			});
	}
	return {
		size: file.size,
		mime: file.mime,
		available: () => file.available?.() !== false,
		advance(plan) {
			if (
				signal.aborted ||
				playlist.held ||
				!Number.isSafeInteger(plan.offset) ||
				plan.offset < 0 ||
				plan.offset >= file.size
			)
				return;
			hint = plan;
			schedule();
		},
		async read(offset, length, stop, purpose) {
			stop.throwIfAborted();
			life.throwIfAborted();
			if (file.available?.() === false) throw Error("Provider unavailable");
			if (playlist.held) throw Error("Playback held");
			if (signal.aborted || offset % page || length !== Math.min(page, file.size - offset))
				return file.read(offset, length, stop, purpose);
			const hit = blocks.get(offset);
			if (hit) return hit.bytes;
			demands++;
			try {
				const job = pending;
				if (job?.offset === offset) {
					const abort = () => job.cancel.abort();
					stop.addEventListener("abort", abort, { once: true });
					try {
						const bytes = await job.result;
						job.cancel.signal.throwIfAborted();
						if (file.available?.() === false) throw Error("Provider unavailable");
						return bytes;
					} finally {
						stop.removeEventListener("abort", abort);
						stop.throwIfAborted();
					}
				}
				if (job) {
					pending = undefined;
					job.cancel.abort();
				}
				return await download(offset, AbortSignal.any([signal, stop]), purpose);
			} finally {
				demands--;
				schedule();
			}
		},
	};
}
