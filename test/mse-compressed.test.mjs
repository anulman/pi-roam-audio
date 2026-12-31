import assert from "node:assert/strict";
import test from "node:test";
import { acceptsCompressed, decoder } from "../mse-compressed.ts";
import { frame } from "../mse-frame.ts";
import { page } from "../mse-read.ts";
import { openRange } from "../mse-wave.ts";

function recording() {
	const calls = [];
	const size = 384 * 1000000;
	const file = {
		mime: "audio/mpeg",
		size,
		async read(off, n, signal, purpose) {
			signal.throwIfAborted();
			assert(off >= 0 && n <= page && off + n <= size);
			calls.push({ off, n, purpose });
			const out = new Uint8Array(n);
			for (let i = (384 - (off % 384)) % 384; i + 4 <= n; i += 384) out.set([255, 251, 148, 0], i);
			return out;
		},
	};
	return { file, calls };
}
function fake(t, decode) {
	const original = globalThis.OfflineAudioContext;
	t.after(() => {
		if (original) globalThis.OfflineAudioContext = original;
		else delete globalThis.OfflineAudioContext;
	});
	globalThis.OfflineAudioContext = class {
		constructor(channels, frames, rate) {
			assert.equal(frames, 1);
			this.sampleRate = rate;
			this.channels = channels;
		}
		async decodeAudioData(data) {
			const length = (data.byteLength / 384) * 1152;
			return decode({
				sampleRate: this.sampleRate,
				numberOfChannels: this.channels,
				length,
				getChannelData: () => new Float32Array(length),
			});
		}
	};
}
test("preflight checks the actual decoder before accepting a compressed recording", async (t) => {
	let fail = true;
	fake(t, (y) => (fail ? { ...y, length: y.length - 1 } : y));
	const { file, calls } = recording();
	const signal = new AbortController().signal;
	assert(!(await acceptsCompressed({ ...file, mime: "audio/wav" }, signal)));
	assert.equal(calls.length, 0);
	assert(!(await acceptsCompressed(file, signal)));
	fail = false;
	assert(await acceptsCompressed(file, signal));
	assert(calls.length <= 4 && calls.every((c) => c.purpose === "warm"));
});
test("inline gain is applied to exact samples across overlapping decoder windows and direct seeks", async () => {
	const { file, calls } = recording();
	const signal = new AbortController().signal;
	let gain = 1,
		windows = 0;
	const track = await openRange(
		file,
		await file.read(0, page, signal),
		signal,
		() => gain,
		async ({ count }) => {
			windows++;
			return [new Float32Array(count).fill(0.5), new Float32Array(count).fill(-0.5)];
		},
	);
	let seconds = 0;
	for (let i = 0; i < 60; i++) {
		const segment = await track.segment(seconds, signal);
		assert.equal(segment.start, seconds);
		seconds = segment.end;
	}
	assert(windows >= 2 && windows <= 3);
	assert(calls.length <= 3);
	gain = 0.2;
	track.reset();
	for (const at of [18000.3, 120.76]) {
		const seg = await track.segment(at, signal, false, true);
		assert(seg.start <= at && seg.end > at);
		const data = Buffer.from(seg.data);
		const decoded = frame(data.subarray(data.readUInt32BE() + 8), {
			sampleRate: 48000,
			channels: 2,
			frames: (file.size / 384) * 1152,
			block: 512,
			depth: 24,
		});
		assert.equal(decoded.pcm[0][0], 838861);
		assert.equal(decoded.pcm[1][0], -838861);
	}
	assert(calls.length <= 7);
});
test("reject malformed decode requests and discard completed PCM after cancellation", async (t) => {
	const held = Promise.withResolvers();
	let calls = 0;
	fake(t, async (result) => {
		calls++;
		await held.promise;
		return result;
	});
	const decode = decoder(),
		request = { channels: 2, sampleRate: 48000, count: 1152, data: new Uint8Array(384) },
		controller = new AbortController();
	for (const bad of [
		{ count: 200000 },
		{ channels: 3 },
		{ data: new Uint8Array(4 * page + 1) },
		{ sampleRate: 96000 },
	])
		await assert.rejects(decode({ ...request, ...bad }, controller.signal));
	assert.equal(calls, 0);
	const result = decode(request, controller.signal);
	controller.abort();
	held.resolve();
	await assert.rejects(result, { name: "AbortError" });
	assert.equal(calls, 1);
});
