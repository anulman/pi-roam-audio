import assert from "node:assert/strict";
import test from "node:test";
import { openFlac } from "../mse-flac.ts";
import { MseGain } from "../mse-gain.ts";
import { page } from "../mse-read.ts";

function silence() {
	const sampleRate = 44100;
	const frames = 512 * 512;
	const head = Buffer.alloc(42);
	head.write("fLaC");
	head.writeUInt32BE(0x80000022, 4);
	head.writeUInt16BE(512, 8);
	head.writeUInt16BE(512, 10);
	head.writeUInt32BE((sampleRate << 12) | (1 << 9) | (23 << 4), 18);
	head.writeUInt32BE(frames, 22);
	const gain = new MseGain({ sampleRate, frames, depth: 24, channels: 2, block: 512 });
	const pcm = [new Int32Array(frames), new Int32Array(frames)];
	return Buffer.concat([head, ...gain.pack({ start: 0, count: frames, pcm }).map((p) => p.data)]);
}

test("cold seek can feed the next 650ms from one range while its successor is pending", async () => {
	const data = silence();
	const life = new AbortController();
	const hold = Promise.withResolvers();
	const pending = [];
	const file = {
		size: data.length,
		async read(offset, count, signal) {
			pending.push(signal);
			if (pending.length > 1) await hold.promise;
			signal.throwIfAborted();
			return data.subarray(offset, offset + count);
		},
	};
	const stream = await openFlac(file, data.subarray(0, page), life.signal, () => 1);
	let end = 3.47;
	const decode = (async () => {
		while (end < 4.12) {
			const segment = await stream.segment(end, life.signal);
			assert(segment.start <= end && segment.end > end);
			end = segment.end;
		}
	})();
	try {
		await new Promise((resolve) => setImmediate(resolve));
		assert(end >= 4.12);
		assert.equal(pending.length, 2);
	} finally {
		life.abort();
		stream.reset();
		hold.resolve();
		await Promise.allSettled([decode]);
	}
	assert(pending.at(-1).aborted);
	await decode;
});
