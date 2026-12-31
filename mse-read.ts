import { beginRefill, refill } from "./diagnostics.ts";
import type { MediaFile, ReadPurpose } from "./driver-contract.ts";
export const page = 256 * 1024;
export type Chunk = Uint8Array<ArrayBuffer>;
export type Horizon = { offset: number } & (
	| { end: number }
	| { format: import("./mse-frame.ts").Format; target: number }
	| { packets: number; probe: number }
);
export type RangeInput = MediaFile & { advance?(hint: Horizon): void };
export const reserveSeconds = 34;
export function raw(file: MediaFile, offset: number, signal: AbortSignal, purpose: ReadPurpose = "current") {
	const stop = new AbortController();
	const running = AbortSignal.any([stop.signal, signal]);
	const stream = new ReadableStream<Chunk>(
		{
			async pull(controller) {
				running.throwIfAborted();
				const length = Math.min(page, file.size - offset);
				if (length <= 0) return controller.close();
				const finish = beginRefill(`audio.pending.${purpose}`, running);
				refill(`audio.read.${purpose}`);
				try {
					if (file.available?.() === false) throw Error("Provider unavailable");
					const bytes = await file.read(offset, length, running, purpose);
					running.throwIfAborted();
					if (bytes.byteLength !== length) throw Error("Short provider range");
					controller.enqueue(bytes);
					finish?.(`audio.read.${purpose}-ok`, purpose === "warm" ? undefined : "audio.more.read");
				} catch (error) {
					finish?.(`audio.read.${purpose}-${running.aborted ? "abort" : "failed"}`);
					throw error;
				}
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
