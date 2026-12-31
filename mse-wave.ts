import { compressed, compressedSource, type Decode, decoder } from "./mse-compressed.ts";
import { openFlac, Pages } from "./mse-flac.ts";
import { valid } from "./mse-frame.ts";
import { MseGain } from "./mse-gain.ts";
import { fragment } from "./mse-mp4.ts";
import type { Chunk } from "./mse-read.ts";
import { type RangeInput, reserveSeconds } from "./mse-read.ts";

export const waveMime = "audio/wav; codecs=1";
const headerBytes = 44;
function wave(header: Uint8Array, size: number) {
	const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
	valid(
		view.byteLength >= headerBytes &&
			view.getUint32(0) === 0x52494646 &&
			view.getUint32(4, true) + 8 === size &&
			view.getUint32(8) === 0x57415645 &&
			view.getUint32(12) === 0x666d7420 &&
			view.getUint32(16, true) === 16 &&
			view.getUint16(20, true) === 1 &&
			view.getUint32(36) === 0x64617461 &&
			view.getUint32(40, true) + headerBytes === size,
	);
	const channels = view.getUint16(22, true),
		sampleRate = view.getUint32(24, true),
		depth = view.getUint16(34, true);
	const stride = (channels * depth) / 8,
		frames = (size - headerBytes) / stride;
	valid(
		(channels === 1 || channels === 2) &&
			(depth === 16 || depth === 24) &&
			view.getUint16(32, true) === stride &&
			view.getUint32(28, true) === sampleRate * stride &&
			Number.isInteger(frames) &&
			frames >= 16,
	);
	const gain = new MseGain({ channels, sampleRate, depth, frames, block: 4096 });
	return { channels, sampleRate, depth, stride, frames, gain };
}
export function acceptsWave(header: Uint8Array, size: number) {
	try {
		wave(header, size);
		return true;
	} catch {
		return false;
	}
}
function waveSource(pages: Pages, head: Chunk) {
	let previous = -Infinity;
	const { channels, sampleRate, depth, stride, frames, gain } = wave(head, pages.file.size);
	return {
		channels,
		sampleRate,
		depth,
		frames,
		gain,
		reset() {
			previous = -Infinity;
			pages.reset();
		},
		async read(first: number, count: number, stop: AbortSignal) {
			const bytes = count * stride;
			const data = await pages.view(headerBytes + first * stride, bytes, stop);
			stop.throwIfAborted();
			valid(data.length >= bytes);
			if (first < previous || first - previous >= sampleRate / 2) {
				previous = first;
				const offset = headerBytes + first * stride;
				pages.file.advance?.({ offset, end: offset + reserveSeconds * sampleRate * stride });
			}
			const view = new DataView(data.buffer, data.byteOffset, bytes);
			const pcm = Array.from({ length: channels }, () => new Int32Array(count));
			for (let i = 0, o = 0; i < count; i++)
				for (let c = 0; c < channels; c++, o += depth / 8) {
					pcm[c][i] =
						depth === 16 ? view.getInt16(o, true) : view.getUint16(o, true) + (view.getInt8(o + 2) << 16);
				}
			return pcm;
		},
	};
}
export async function openRange(
	file: RangeInput,
	head: Chunk,
	signal: AbortSignal,
	level?: () => number,
	decode: Decode = decoder(),
) {
	if (file.mime !== waveMime && !compressed(file.mime)) return openFlac(file, head, signal, level);
	signal.throwIfAborted();
	const pages = new Pages(file, head);
	const source = file.mime === waveMime ? waveSource(pages, head) : await compressedSource(pages, signal, decode);
	pages.payload();
	const { channels, sampleRate, depth, frames, gain } = source;
	const info = new Uint8Array(34),
		meta = new DataView(info.buffer);
	meta.setUint32(10, (sampleRate << 12) | ((channels - 1) << 9) | ((depth - 1) << 4) | Math.floor(frames / 2 ** 32));
	meta.setUint32(14, frames);
	let sequence = 1;
	return {
		config: gain.init(info),
		duration: frames / sampleRate,
		reset() {
			source.reset();
		},
		async segment(seconds: number, stop: AbortSignal, _refill = false, initial = false) {
			stop.throwIfAborted();
			const at = Math.min(frames - 1, initial ? Math.floor(seconds * sampleRate) : Math.round(seconds * sampleRate));
			valid(Number.isSafeInteger(at) && at >= 0);
			const first = Math.floor(at / gain.block) * gain.block;
			const requested = Math.min(frames - first, gain.block * (level ? 3 : 32));
			const pcm = await source.read(first, requested, stop);
			stop.throwIfAborted();
			const count = pcm[0].length;
			valid(count > 0);
			gain.target(level?.() ?? 1);
			const packets = gain.pack({ start: first, count, bytes: 0, pcm });
			return {
				start: first / sampleRate,
				end: (first + count) / sampleRate,
				data: fragment(sequence++, first, packets),
				last: first + count === frames,
			};
		},
	};
}
