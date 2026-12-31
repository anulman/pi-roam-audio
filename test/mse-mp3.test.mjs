import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Pages } from "../mse-flac.ts";
import { mp3 } from "../mse-mp3.ts";
import { Demand } from "../mse-pump.ts";
import { page } from "../mse-read.ts";
import { rolling } from "../mse-window.ts";

const signal = new AbortController().signal;
const samples = 1152;

// Synthetic MPEG headers, packet ordinal in the payload; no actual audio.
function pages(size, fill) {
	const reads = [];
	return {
		file: { size },
		reads,
		async view(offset, minimum, stop) {
			stop.throwIfAborted();
			assert.ok(Number.isSafeInteger(offset) && offset >= 0 && offset < size);
			assert.ok(Number.isSafeInteger(minimum) && minimum > 0 && minimum <= 256 * 1024);
			reads.push([offset, minimum]);
			return fill(offset, Math.min(size, offset + minimum));
		},
	};
}
function stored(data) {
	return pages(data.length, (lo, hi) => data.subarray(lo, hi));
}
function packet(n, high = false) {
	const b = Buffer.alloc(high ? 576 : 384);
	b.set([255, 251, high ? 180 : 148, 0]);
	b.writeUInt32BE(n, 40);
	return b;
}
function ordinal(w) {
	return new DataView(w.data.buffer).getUint32(40);
}

test("sparse multi-GiB CBR skips ID3 artwork and seeks without scanning", async () => {
	const count = 12000000,
		base = 10 + 2 ** 24;
	const source = pages(base + count * 384 + 128, (lo, hi) => {
		if (!lo) return Buffer.from([73, 68, 51, 4, 0, 0, 8, 0, 0, 0]);
		if (lo === base + count * 384) return Buffer.from("TAG".padEnd(128));
		const start = Math.floor((lo - base) / 384);
		const blocks = [];
		for (let i = start; i < count && base + i * 384 < hi; i++) blocks.push(packet(i));
		const skip = lo - base - start * 384;
		return Buffer.concat(blocks).subarray(skip, skip + hi - lo);
	});
	const stream = await mp3(source, signal);
	assert.equal(stream.frames, count * samples);
	assert.equal(stream.sampleRate, 48000);
	for (const at of [0, 48000, 96000, stream.frames - 1, stream.frames / 2 + 123, 1]) {
		const before = source.reads.length;
		const w = await stream.window(at, signal);
		assert.equal(ordinal(w) * samples, w.start);
		assert.ok(w.start <= at && w.start + w.count > at && w.count < 48000 * 3);
		assert.equal(w.data.length, (w.count / samples) * 384);
		assert.ok(source.reads.length - before <= 2);
	}
	assert.ok(source.reads.length <= 15);
	await assert.rejects(stream.window(0, AbortSignal.abort()), { name: "AbortError" });
});

function indexed() {
	const count = 2048;
	const head = packet(0);
	head.write("Xing", 36);
	head.writeUInt32BE(15, 40);
	head.writeUInt32BE(count, 44);
	head.writeUInt32BE(head.length + count * 480, 48);
	for (let i = 0; i < 100; i++) head[52 + i] = Math.floor((256 * i) / 100);
	head.write("LAME", 156);
	head.set([0x24, 0x03, 0x84], 177);
	return Buffer.concat([head, ...Array.from({ length: count }, (_, n) => packet(n, n % 2 === 1))]);
}

test("Xing skips metadata, trims LAME delay, preserves packet continuity after a coarse seek", async () => {
	const source = stored(indexed());
	const stream = await mp3(source, signal);
	assert.equal(stream.frames, 2048 * samples - 576 - 900);
	let shift;
	for (let at = 48000 * 15; at < stream.frames - 96000; at += 48000) {
		const w = await stream.window(at, signal);
		const error = ordinal(w) - (w.start + 1105) / samples;
		shift ??= error;
		assert.equal(error, shift);
		assert.ok(Math.abs(error) <= 9);
		assert.ok(w.start <= at - 4800 && w.start + w.count > at + 48512);
		assert.equal(w.data.length, w.data.buffer.byteLength);
	}
	const first = await stream.window(0, signal);
	assert.equal(first.start, -1105);
	assert.equal(ordinal(first), 0);
	const last = await stream.window(stream.frames - 1, signal);
	assert.equal(ordinal(last) + last.count / samples, 2048);
	assert.equal(ordinal(await stream.window(48000, signal)), Math.floor((48000 + 1105) / samples) - 12);
});

test("invalid, unindexed VBR, inconsistent Xing and malformed packet runs fail closed", async () => {
	const data = indexed();
	for (const b of [
		Buffer.alloc(400),
		Buffer.from([73, 68, 51, 4, 0, 0, 128, ...Buffer.alloc(500)]),
		data.subarray(384),
		data.subarray(0, -10),
	]) {
		await assert.rejects(mp3(stored(b), signal), /unsupported MP3/);
	}
	for (const [i, value] of [
		[0, 0],
		[1, 243],
		[43, 3],
		[44, 255],
		[72, 0],
		[384 + 3, 192],
	]) {
		const b = Buffer.from(data);
		b[i] = value;
		await assert.rejects(mp3(stored(b), signal), /unsupported MP3/);
	}
	const stream = await mp3(stored(data), signal);
	data[384 + 16 * 960] = 0;
	await assert.rejects(stream.window(0, signal), /unsupported MP3/);
	await assert.rejects(stream.window(stream.frames, signal), /unsupported MP3/);
});

test("mono Info may use a different bitrate from padded 44.1 kHz CBR packets", async () => {
	const count = 500;
	const stride = (144000 * 128) / 44100;
	const head = Buffer.alloc(208);
	head.set([255, 251, 80, 192]);
	head.write("Info", 21);
	head.writeUInt32BE(3, 25);
	head.writeUInt32BE(count, 29);
	head.writeUInt32BE(head.length + Math.floor(stride * count), 33);
	const b = Buffer.concat([
		head,
		...Array.from({ length: count }, (_, i) => {
			const len = Math.floor((i + 1) * stride) - Math.floor(i * stride);
			const packet = Buffer.alloc(len);
			packet.set([255, 251, len === 418 ? 146 : 144, 192]);
			packet.writeUInt32BE(i, 40);
			return packet;
		}),
	]);
	const stream = await mp3(stored(b), signal);
	assert.equal(stream.channels, 1);
	assert.equal(stream.sampleRate, 44100);
	assert.equal(stream.frames, count * samples);
	for (const at of [0, 4 * 44100, stream.frames - 1]) {
		const w = await stream.window(at, signal);
		assert.equal(ordinal(w) * samples, w.start);
	}
});

test("a late Xing seek can exhaust physical packets several seconds before the advertised end", async () => {
	const data = indexed();
	for (let i = 1; i < 100; i++) data[52 + i] = Math.min(255, data[52 + i] + 40);
	const source = stored(data);
	const stream = await mp3(source, signal);
	let at = 36 * 48000;
	let last;
	while (at < stream.frames) {
		const before = source.reads.length;
		last = await stream.window(at, signal);
		assert.ok(last.start + last.count > at);
		assert.ok(source.reads.length - before <= 7);
		at = last.start + last.count;
	}
	assert.equal(ordinal(last) + last.count / samples, 2048);
});

test("VBR horizon follows alternating 128 and 192 kb/s packets across page boundaries", async (t) => {
	const data = indexed(),
		life = new AbortController();
	t.after(() => life.abort());
	const calls = [];
	let offline = false;
	const head = data.subarray(0, page);
	const file = rolling(
		{
			size: data.length,
			mime: "audio/mpeg",
			windowLease: () => ({ signal: life.signal, active: () => true }),
			async read(at, n) {
				if (offline) throw Error("offline");
				calls.push(at);
				return data.subarray(at, at + n);
			},
		},
		head,
		life.signal,
		Object.assign(new EventTarget(), { paused: false, playbackRate: 1 }),
		new Demand(),
	);
	const pages = new Pages(file, head);
	const stream = await mp3(pages, life.signal);
	pages.payload();
	await stream.window(0, life.signal);
	await wait(35);
	assert.deepEqual(calls, [data.length - 128, page, 2 * page]);
	offline = true;
	for (let i = 1; i <= 31; i++) assert((await stream.window(i * 48000, life.signal)).data.length > 0);
});
