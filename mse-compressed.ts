import type { MediaFile } from "./driver-contract.ts";
import { Pages } from "./mse-flac.ts";
import { valid } from "./mse-frame.ts";
import { MseGain } from "./mse-gain.ts";
import { m4a } from "./mse-m4a.ts";
import { mp3 } from "./mse-mp3.ts";
import { type Chunk, page } from "./mse-read.ts";

export type Compressed = {
	sampleRate: number;
	channels: 1 | 2;
	frames: number;
	window(at: number, signal: AbortSignal): Promise<{ data: Chunk; start: number; count: number }>;
};
export function compressed(mime: string) {
	return mime === "audio/mpeg" || mime === "audio/mp4";
}
export type DecodeRequest = { sampleRate: number; channels: 1 | 2; count: number; data: Chunk };
export type Samples = Float32Array<ArrayBuffer>[];
export type Decode = (request: DecodeRequest, signal: AbortSignal) => Promise<Samples>;
export function decoder(): Decode {
	let context: OfflineAudioContext | undefined;
	return async ({ sampleRate, channels, count, data }, signal) => {
		signal.throwIfAborted();
		valid(
			(sampleRate === 32000 || sampleRate === 44100 || sampleRate === 48000) &&
				(channels === 1 || channels === 2) &&
				Number.isInteger(count) &&
				count > 0 &&
				count <= 3 * sampleRate &&
				data.length > 0 &&
				data.length <= 4 * page,
		);
		if (context?.sampleRate !== sampleRate) context = new OfflineAudioContext(channels, 1, sampleRate);
		const decoded = await context.decodeAudioData(
			data.byteOffset === 0 && data.buffer.byteLength === data.length ? data.buffer : data.slice().buffer,
		);
		signal.throwIfAborted();
		valid(decoded.sampleRate === sampleRate && decoded.numberOfChannels === channels && decoded.length === count);
		return Array.from({ length: channels }, (_, i) => decoded.getChannelData(i).slice());
	};
}
export async function compressedSource(pages: Pages, signal: AbortSignal, decode: Decode) {
	const stream = await (pages.file.mime === "audio/mpeg" ? mp3 : m4a)(pages, signal);
	signal.throwIfAborted();
	const { sampleRate, channels, frames } = stream;
	valid(Number.isSafeInteger(frames) && frames >= 16 && frames < 2 ** 36);
	const gain = new MseGain({ channels, sampleRate, depth: 24, frames, block: 4096 });
	let cached: { samples: Samples; first: number; start: number; end: number } | undefined;
	return {
		sampleRate,
		channels,
		frames,
		depth: 24,
		gain,
		reset() {
			cached = undefined;
			pages.reset();
		},
		async read(first: number, requested: number, stop: AbortSignal) {
			stop.throwIfAborted();
			if (!cached || first < cached.first || first >= cached.end) {
				const { start, count, data } = await stream.window(first, stop);
				stop.throwIfAborted();
				const end = start + count >= frames ? frames : Math.floor((start + count) / gain.block) * gain.block;
				valid(Number.isSafeInteger(start) && start <= first && end > first);
				const samples = await decode({ sampleRate, channels, count, data }, stop);
				stop.throwIfAborted();
				cached = { samples, start, first, end };
			}
			const offset = first - cached.start,
				limit = offset + Math.min(requested, cached.end - first);
			const pcm = cached.samples.map((source) =>
				Int32Array.from(source.subarray(offset, limit), (value) =>
					Math.max(-8388608, Math.min(8388607, Math.round(value * 8388608))),
				),
			);
			return pcm;
		},
	};
}
export async function acceptsCompressed(file: MediaFile, signal: AbortSignal) {
	if (!compressed(file.mime) || !Number.isSafeInteger(file.size) || file.size < 16 || file.available?.() === false)
		return false;
	const guarded: MediaFile = {
		mime: file.mime,
		size: file.size,
		available: () => file.available?.() !== false,
		read: (offset, length, stop) => file.read(offset, length, stop, "warm"),
	};
	try {
		signal.throwIfAborted();
		const length = Math.min(page, file.size),
			head = await guarded.read(0, length, signal);
		signal.throwIfAborted();
		valid(head.length === length);
		const source = await compressedSource(new Pages(guarded, head), signal, decoder());
		await source.read(0, 1, signal);
		return !signal.aborted && file.available?.() !== false;
	} catch {
		signal.throwIfAborted();
		return false;
	}
}
