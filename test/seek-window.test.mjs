import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { openFlac } from "../mse-flac.ts";
import { frame } from "../mse-frame.ts";
import { MseGain } from "../mse-gain.ts";
import { Demand } from "../mse-pump.ts";
import { page } from "../mse-read.ts";
import { rolling } from "../mse-window.ts";

function fixture(blocks = 512, sample = 0) {
	const sampleRate = 44100;
	const frames = 512 * blocks;
	const head = Buffer.alloc(42);
	head.write("fLaC");
	head.writeUInt32BE(0x80000022, 4);
	head.writeUInt16BE(512, 8);
	head.writeUInt16BE(512, 10);
	head.writeUInt32BE((sampleRate << 12) | (1 << 9) | (23 << 4), 18);
	head.writeUInt32BE(frames, 22);
	const gain = new MseGain({ sampleRate, frames, depth: 24, channels: 2, block: 512 });
	const pcm = [new Int32Array(frames).fill(sample), new Int32Array(frames).fill(sample)];
	return Buffer.concat([head, ...gain.pack({ start: 0, count: frames, pcm }).map((p) => p.data)]);
}

test("cold seek can feed the next 650ms from one range while its successor is pending", async () => {
	const data = fixture();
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

for (const playing of [true, false])
	test(`inline ranges stop at the compressed window, playing=${playing}`, async () => {
		const data = fixture(1024);
		const calls = [];
		const life = new AbortController();
		const file = {
			size: data.length,
			async read(offset, count, signal) {
				calls.push([offset, count]);
				signal.throwIfAborted();
				return data.subarray(offset, offset + count);
			},
		};
		const stream = await openFlac(file, data.subarray(0, page), life.signal, () => 1);
		await stream.segment(0, life.signal, false, false, playing);
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(
			calls,
			Array.from({ length: playing ? 6 : 1 }, (_, i) => [(i + 1) * page, page]),
		);
		stream.reset();
		life.abort();
	});

test("a failed speculative range cannot discard earlier complete pages or start retries", async () => {
	const data = fixture();
	const life = new AbortController();
	const offsets = [];
	const file = {
		size: data.length,
		async read(offset, count) {
			offsets.push(offset);
			if (offset === 5 * page) throw Error("offline");
			return data.subarray(offset, offset + count);
		},
	};
	const stream = await openFlac(file, data.subarray(0, page), life.signal, () => 1);
	let end = (await stream.segment(0, life.signal)).end;
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(offsets.length, 5);
	await assert.rejects(async () => {
		while (end < stream.duration) end = (await stream.segment(end, life.signal)).end;
	});
	assert(end > 3 && end < 5);
	assert.deepEqual(offsets, [page, 2 * page, 3 * page, 4 * page, 5 * page]);
	life.abort();
});

test("reset aborts the sole speculative pull and ignores its late reply", async () => {
	const data = fixture();
	const life = new AbortController();
	const hold = Promise.withResolvers();
	const requests = [];
	const file = {
		size: data.length,
		async read(offset, count, signal) {
			requests.push({ offset, signal });
			if (requests.length === 2) await hold.promise;
			return data.subarray(offset, offset + count);
		},
	};
	const stream = await openFlac(file, data.subarray(0, page), life.signal, () => 1);
	await stream.segment(0, life.signal);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(requests.length, 2);
	stream.reset();
	assert(requests[1].signal.aborted);
	hold.resolve();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(requests.length, 2);
	const resumed = await stream.segment(3.47, life.signal);
	assert(resumed.start <= 3.47 && resumed.end > 3.47);
	assert(requests[2].offset > 3 * page && !requests[2].signal.aborted);
	life.abort();
});

test("backward seeks skip sync bytes in verbatim 24-bit samples without rescanning the file", async () => {
	const data = fixture(4096, -2048);
	for (const gain of [undefined, () => 1]) {
		const life = new AbortController();
		const offsets = [];
		const file = {
			size: data.length,
			async read(offset, count) {
				offsets.push(offset);
				return data.subarray(offset, offset + count);
			},
		};
		const stream = await openFlac(file, data.subarray(0, page), life.signal, gain);
		for (const target of [44, 36]) {
			offsets.length = 0;
			const result = await stream.segment(target, life.signal, false, false, false);
			assert(result.start <= target && result.end > target);
			assert(offsets.length <= 2 && offsets.every((offset) => offset > 8 * 1024 * 1024));
			stream.reset();
		}
		life.abort();
	}
});

test("private FLAC plays 30 seconds during provider outage, rewinds and keeps managed gain live", async (t) => {
	const data = fixture(4200, 10000),
		life = new AbortController(),
		playlist = new Demand();
	const audio = Object.assign(new EventTarget(), { paused: false, playbackRate: 1 });
	const calls = [];
	let offline = false;
	const head = data.subarray(0, page);
	const file = rolling(
		{
			size: data.length,
			mime: "audio/flac",
			windowLease: () => ({ signal: life.signal, active: () => true }),
			async read(offset, n) {
				if (offline) throw Error("network offline");
				calls.push(offset);
				return data.subarray(offset, offset + n);
			},
		},
		head,
		life.signal,
		audio,
		playlist,
	);
	const stream = await openFlac(file, head, life.signal, () => playlist.gain);
	t.after(() => {
		stream.reset();
		life.abort();
	});
	let at = (await stream.segment(0, life.signal)).end;
	for (let n = 0; n < 200 && calls.length < 34; n++) await wait(5);
	assert(calls.length >= 34 && calls.length <= 37);
	assert.equal(new Set(calls).size, calls.length);
	offline = true;
	playlist.voice(true);
	playlist.level(0.2);
	assert.deepEqual(playlist.policy, { ahead: 0.34, refill: 0.27 });
	while (at < 30.2) at = (await stream.segment(at, life.signal)).end;
	const amplitude = async () => {
		const segment = await stream.segment(at, life.signal);
		at = segment.end;
		const bytes = Buffer.from(segment.data);
		return frame(bytes.subarray(bytes.readUInt32BE() + 8), {
			channels: 2,
			depth: 24,
			sampleRate: 44100,
			frames: 4200 * 512,
			block: 512,
		}).pcm[0][0];
	};
	assert.equal(await amplitude(), 2000);
	playlist.level(1);
	for (let n = 0; n < 65; n++) await amplitude();
	assert((await amplitude()) > 9990);
	stream.reset();
	audio.dispatchEvent(new Event("seeking"));
	const back = await stream.segment(0.3, life.signal);
	assert(back.start <= 0.3 && back.end > 0.3);
});
