import { refill } from "./diagnostics.ts";

import { FlacError, type Format, frame, framePrefix, Incomplete, valid } from "./mse-frame.ts";
import { MseGain } from "./mse-gain.ts";
import { fragment, init, type Packet } from "./mse-mp4.ts";
import { type Chunk, page, type RangeInput, raw, reserveSeconds } from "./mse-read.ts";

const maxMetadata = 8 * 1024 * 1024;
type Point = { first: number; offset: number };
export class Pages {
	readonly file: RangeInput;
	purpose?: "current" | "prefetch";
	#cache = new Map<number, Chunk>();
	#reader?: {
		signal: AbortSignal;
		offset: number;
		source: ReturnType<typeof raw>;
		pending: Promise<ReadableStreamReadResult<Chunk>>[];
	};
	ahead = 0;
	#aligned = false;
	payload() {
		if (!this.file.advance) return;
		this.#aligned = true;
		for (const at of this.#cache.keys()) if (at % page) this.#cache.delete(at);
	}
	constructor(file: RangeInput, head: Chunk) {
		this.file = file;
		this.#cache.set(0, head);
	}
	reset() {
		this.ahead = 0;
		void this.#reader?.source.cancel().catch(() => {});
		this.#reader = undefined;
	}
	async bytes(offset: number, signal: AbortSignal) {
		signal.throwIfAborted();
		valid(offset >= 0 && offset < this.file.size);
		const hit = this.#cache.get(offset);
		if (hit) {
			if (this.purpose) refill("audio.decode.cache");
			return hit;
		}
		refill("audio.decode.miss");
		let reader = this.#reader;
		if (!reader || reader.offset !== offset || reader.signal !== signal) {
			void reader?.source.cancel().catch(() => {});
			reader = this.#reader = {
				signal,
				offset,
				source: raw(this.file, offset, signal, this.purpose),
				pending: [],
			};
		}
		const packet = await (reader.pending.shift() ?? reader.source.read());
		signal.throwIfAborted();
		valid(!packet.done);
		reader.offset += packet.value.length;
		while (reader.pending.length < this.ahead && reader.offset + page * reader.pending.length < this.file.size) {
			const next = reader.source.read();
			void next.catch(() => {});
			reader.pending.push(next);
		}
		if (this.#cache.size >= 2) this.#cache.delete(this.#cache.keys().next().value!);
		this.#cache.set(offset, packet.value);
		return packet.value;
	}
	async view(offset: number, minimum: number, signal: AbortSignal) {
		let start = this.#aligned ? offset - (offset % page) : offset;
		for (const [base, cached] of this.#cache) {
			if (offset >= base && offset < base + cached.length) start = base;
		}
		const data = (await this.bytes(start, signal)).subarray(offset - start);
		if (data.length >= minimum || start + page >= this.file.size) return data;
		const extra = await this.bytes(start + page, signal);
		const buffer = new Uint8Array(data.length + extra.length);
		buffer.set(data);
		buffer.set(extra, data.length);
		return buffer;
	}
}
function formatOf(bytes: Uint8Array): Format {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	valid(data.getUint32(0) === 0x664c6143 && (data.getUint32(4) & 0x7fffffff) === 34);
	const info = data.getUint32(18),
		sampleRate = info >>> 12,
		channels = ((info >>> 9) & 7) + 1,
		depth = ((info >>> 4) & 31) + 1;
	const frames = (info & 15) * 2 ** 32 + data.getUint32(22),
		block = data.getUint16(10);
	valid(
		sampleRate >= 8000 &&
			sampleRate <= 192000 &&
			frames > 0 &&
			frames <= sampleRate * 86400 &&
			(channels === 1 || channels === 2) &&
			depth >= 8 &&
			depth <= 24 &&
			data.getUint16(8) >= 16 &&
			data.getUint16(8) <= block &&
			block <= 16384,
	);
	return { sampleRate, channels, frames, block, depth };
}
export function acceptsFlac(bytes: Uint8Array) {
	try {
		const format = formatOf(bytes);
		new MseGain(format);
		return true;
	} catch {
		return false;
	}
}
async function header(pages: Pages, signal: AbortSignal) {
	const bytes = await pages.bytes(0, signal),
		format = formatOf(bytes);
	let offset = 42,
		last = bytes[4] & 128;
	for (let i = 0; !last; i++) {
		valid(i < 128);
		const m = await pages.view(offset, 4, signal);
		valid(m.length >= 4 && (m[0] & 127) > 0 && (m[0] & 127) < 127);
		last = m[0] & 128;
		offset += 4 + (m[1] << 16) + (m[2] << 8) + m[3];
		valid(offset <= maxMetadata);
	}
	valid(offset < pages.file.size);
	return { offset, format };
}
async function decode(pages: Pages, format: Format, point: Point, signal: AbortSignal) {
	const bytes = await pages.view(point.offset, 1, signal);
	try {
		return frame(bytes, format, point.first);
	} catch (error) {
		if (!(error instanceof Incomplete) || bytes.length >= page || bytes.length + point.offset === pages.file.size)
			throw new FlacError("Invalid FLAC frame.");
		try {
			return frame(await pages.view(point.offset, page, signal), format, point.first);
		} catch {
			signal.throwIfAborted();
			throw new FlacError("Incomplete FLAC frame.");
		}
	}
}
async function seek(pages: Pages, format: Format, target: number, low: Point, signal: AbortSignal) {
	let high = { first: format.frames, offset: pages.file.size };
	for (let i = 0; i < 10 && high.offset - low.offset > page && target - low.first > format.sampleRate; i++) {
		const guess =
			low.offset + Math.floor(((target - low.first) / (high.first - low.first)) * (high.offset - low.offset));
		const offset = Math.max(low.offset + 1, guess - Math.min(page / 4, Math.floor((high.offset - low.offset) / 8)));
		const bytes = await pages.view(offset, page, signal);
		let found = false,
			attempts = 0;
		for (let j = 0; j < bytes.length - 6; j++) {
			if (!framePrefix(bytes, j, format)) continue;
			if (++attempts > 256) return low;
			try {
				const { start } = frame(bytes.subarray(j), format);
				if (start <= low.first || start >= high.first) continue;
				const point = { first: start, offset: offset + j };
				if (start <= target) low = point;
				else high = point;
				found = true;
				break;
			} catch {}
		}
		if (!found) break;
	}
	return low;
}
export async function openFlac(file: RangeInput, head: Chunk, signal: AbortSignal, level?: () => number) {
	valid(Number.isSafeInteger(file.size) && file.size >= 42);
	const pages = new Pages(file, head);
	const { offset, format } = await header(pages, signal);
	pages.payload();
	pages.purpose = level ? "prefetch" : "current";
	const { sampleRate: rate, frames, channels, depth } = format;
	const pagesPerSecond = (file.size - offset) / page / (frames / rate);
	const lookahead = file.advance ? 0 : Math.min(5, Math.ceil(4 * pagesPerSecond));
	const beginning = { offset, first: 0 };
	let cursor = beginning;
	const history = new Map<number, Point>();
	let lastHint = -Infinity;
	function remember(point: Point) {
		if (!file.advance) return;
		const key = Math.floor((point.first * 2) / rate);
		if (!history.has(key)) history.set(key, point);
		if (history.size > 96) history.delete(history.keys().next().value!);
		if (point.first < lastHint || point.first - lastHint >= rate / 2) {
			lastHint = point.first;
			file.advance({ offset: point.offset, format, target: point.first + reserveSeconds * rate });
		}
	}
	function anchor(at: number) {
		let best = cursor.first <= at ? cursor : beginning;
		for (const point of history.values()) if (point.first <= at && point.first > best.first) best = point;
		return best;
	}
	let sequence = 1;
	const gain = level ? new MseGain(format) : undefined;
	let paused = () => {};
	let active: ReturnType<typeof frame> | undefined;
	let loaded: ReadableStreamDefaultReader<ReturnType<typeof frame>> | undefined;
	function predecode(at: number, playing: boolean) {
		const local = new AbortController();
		const stop = AbortSignal.any([signal, local.signal]);

		let index: Point | undefined;
		const stream = new ReadableStream<ReturnType<typeof frame>>(
			{
				async pull(controller) {
					stop.throwIfAborted();
					refill("audio.decode.pull");
					if (!index) {
						index = await seek(pages, format, at, anchor(at), stop);
						stop.throwIfAborted();
						pages.ahead = playing ? lookahead : 0;
					}
					let f: ReturnType<typeof frame>;
					const floor = index.offset;
					do {
						valid(index.offset - floor <= 8 * 1024 * 1024);
						f = await decode(pages, format, index, stop);
						stop.throwIfAborted();
						if (index.first + f.count > at) remember(index);
						index = { first: index.first + f.count, offset: index.offset + f.bytes };
						cursor = index;
						valid((index.first === frames) === (index.offset === file.size));
					} while (index.first <= at);
					controller.enqueue(f);
					refill("audio.decode.queued");
					if (index.first === frames) controller.close();
				},
				cancel() {
					local.abort();
				},
			},
			{ highWaterMark: rate * 1.5, size: (f) => f.count },
		);
		const reader = stream.getReader();
		paused = () => {
			pages.reset();
			active = undefined;
			loaded = undefined;
			void reader.cancel().catch(() => {});
		};
		return reader;
	}
	return {
		config: gain?.init(head.subarray(8, 42)) ?? init(rate, channels, depth, head.subarray(8, 42)),
		duration: frames / rate,
		reset() {
			lastHint = -Infinity;
			paused();
		},
		async segment(seconds: number, stop: AbortSignal, refilling = false, initial = false, playing = true) {
			const at = Math.min(frames - 1, initial ? Math.floor(seconds * rate) : Math.round(seconds * rate));
			valid(Number.isSafeInteger(at) && at >= 0);
			if (gain && level) {
				loaded ??= predecode(at, playing);
				if (active && at >= active.start + active.count) active = undefined;
				if (active && at < active.start) {
					paused();
					loaded = predecode(at, playing);
				}
				if (refilling && active && at < active.start + active.count) refill("audio.decode.reuse");
				while (!active || at >= active.start + active.count) {
					if (refilling) refill("audio.decode.read");
					const packet = await loaded.read();
					stop.throwIfAborted();
					valid(!packet.done);
					active = packet.value;
				}
				const off = Math.max(0, Math.floor((at - active.start) / gain.block) * gain.block);
				const first = active.start + off;
				const count = Math.min(active.count - off, gain.block * 3);
				valid(count > 0);
				gain.target(level());
				const packets = gain.pack({
					...active,
					start: first,
					count,
					pcm: active.pcm.map((c) => c.subarray(off, off + count)),
				});
				return {
					start: first / rate,
					end: (first + count) / rate,
					data: fragment(sequence++, first, packets),
					last: first + count === frames,
				};
			}
			const start = anchor(at);
			let point = await seek(pages, format, at, start, stop);
			const packets: Packet[] = [];
			let first = -1;
			const floor = point.offset;
			do {
				stop.throwIfAborted();
				valid(point.offset - floor <= 8 * 1024 * 1024);
				const f = await decode(pages, format, point, stop);
				if (point.first + f.count > at) {
					remember(point);
					if (first < 0) first = point.first;
					const data = (await pages.view(point.offset, f.bytes, stop)).subarray(0, f.bytes);
					packets.push({ count: f.count, data });
				}
				point = { offset: point.offset + f.bytes, first: point.first + f.count };
				valid((point.first === frames) === (point.offset === file.size));
			} while (point.first < frames && point.first < at + rate / 2);
			stop.throwIfAborted();
			cursor = point;
			return {
				start: first / rate,
				end: point.first / rate,
				data: fragment(sequence++, first, packets),
				last: point.first === frames,
			};
		},
	};
}
