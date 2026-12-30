import type { MediaFile } from "./driver-contract.ts";
export const page = 256 * 1024;
export type Chunk = Uint8Array<ArrayBuffer>;
export function raw(file: MediaFile, offset: number, signal: AbortSignal) {
	const stop = new AbortController();
	const running = AbortSignal.any([stop.signal, signal]);
	const stream = new ReadableStream<Chunk>(
		{
			async pull(controller) {
				running.throwIfAborted();
				const length = Math.min(page, file.size - offset);
				if (length <= 0) return controller.close();
				const bytes = await file.read(offset, length, running);
				running.throwIfAborted();
				if (bytes.byteLength !== length) throw Error("Short provider range");
				controller.enqueue(bytes);
				offset += length;
				if (offset === file.size) controller.close();
			},
			cancel() {
				stop.abort();
			},
		},
		{ highWaterMark: 0 },
	);
	return stream.getReader();
}
