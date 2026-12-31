import assert from "node:assert/strict";
import test from "node:test";
import { Pages } from "../mse-flac.ts";
import { m4a } from "../mse-m4a.ts";
import { page } from "../mse-read.ts";

const signal = new AbortController().signal;
const bytes = (...a) => Buffer.from(a),
	zero = Buffer.alloc,
	word = (n) => bytes(n >>> 24, n >>> 16, n >>> 8, n),
	wide = (n) => Buffer.concat([word(Math.floor(n / 2 ** 32)), word(n)]);
function box(type, ...payload) {
	const data = Buffer.concat([Buffer.from(type), ...payload]);
	return Buffer.concat([word(4 + data.length), data]);
}
const full = (type, ...data) => box(type, word(0), ...data);
// Sparse synthetic container: packets have recognizable offsets, not real audio.
function fixture(alac = false) {
	const rate = 44100,
		block = alac ? 4096 : 1024,
		n = 80000,
		skip = alac ? 0 : 1024,
		tail = 76;
	const frames = (n - 1) * block + tail - skip;
	const start = 2 ** 32 + 4096,
		moovAt = start + 300 * n;
	const head = Buffer.concat([box("ftyp", Buffer.from("M4A mp42")), word(1), Buffer.from("mdat"), wide(moovAt - 16)]);
	const config = alac
		? full("alac", word(4096), bytes(0, 16, 40, 10, 14, 2, 0, 255), zero(8), word(rate))
		: full("esds", bytes(3, 25, 0, 1, 0, 4, 17, 64, 21), zero(11), bytes(5, 2, 18, 16, 6, 1, 2));
	const entry = box(
		alac ? "alac" : "mp4a",
		zero(4),
		word(1),
		zero(8),
		word(0x20010),
		zero(4),
		word(rate * 65536),
		config,
	);
	const lengths = zero(4 * n);
	for (let i = 0; i < n; i++) lengths.writeUInt32BE(299 + 2 * (i % 2), 4 * i);
	const stbl = box(
		"stbl",
		full("stsd", word(1), entry),
		full("stts", word(2), word(n - 1), word(block), word(1), word(tail)),
		full("stsc", word(2), word(1), word(30000), word(1), word(3), word(20000), word(1)),
		full("stsz", word(0), word(n), lengths),
		full("co64", word(3), wide(start), wide(start + 9000000), wide(start + 18000000)),
	);
	const ref = box("dinf", full("dref", word(1), box("url ", word(1))));
	const mdia = box(
		"mdia",
		full("mdhd", zero(8), word(rate)),
		full("hdlr", zero(4), Buffer.from("soun")),
		box("minf", ref, stbl),
	);
	const edits = box("edts", full("elst", word(1), word(frames), word(skip), word(65536)));
	const moov = box(
		"moov",
		full("mvhd", zero(8), word(rate)),
		box("trak", edits, mdia),
		box("udta", Buffer.from("private metadata")),
	);
	const size = moovAt + moov.length,
		reads = [];
	function read(offset, length) {
		assert.ok(length > 0 && length <= page && offset >= 0 && offset + length <= size);
		reads.push(offset);
		const out = zero(length);
		if (offset < head.length) head.copy(out, 0, offset);
		for (let i = Math.max(start - offset, 0); i < Math.min(length, moovAt - offset); i++)
			out[i] = (i + offset - start) % 251;
		if (offset + length > moovAt) moov.copy(out, Math.max(0, moovAt - offset), Math.max(0, offset - moovAt));
		return out;
	}
	return {
		moov,
		head,
		moovAt,
		reads,
		start,
		frames,
		skip,
		block,
		open: (advance) => m4a(new Pages({ read, size, advance }, read(0, page)), signal),
	};
}
for (const alac of [false, true])
	test(`${alac ? "ALAC" : "AAC-LC"}: seek by packet past 4 GiB without staging mdat`, async () => {
		const f = fixture(alac),
			stream = await f.open();
		assert.equal(stream.frames, f.frames);
		assert.ok(f.reads.length <= 8 && f.reads.slice(1).every((offset) => offset >= f.moovAt));
		for (const at of [0, 60893 * f.block + 311, f.frames - 1]) {
			const before = f.reads.length;
			const { data, start, count } = await stream.window(at, signal);
			assert.ok(start <= at && start + count > at && count <= 3 * stream.sampleRate);
			assert.ok(data.length <= 1024 * 1024 && data.buffer.byteLength === data.length);
			const packet = (start + f.skip) / f.block,
				offset = packet * 300 - (packet % 2);
			assert.equal(f.reads.length, before + 1);
			assert.equal(f.reads.at(-1), f.start + offset);
			const output = Buffer.from(data);
			assert.equal(output[output.indexOf("mdat") + 4], offset % 251);
			assert.equal(output.indexOf("private metadata"), -1);
			assert.equal(output.includes("iTunSMPB"), !alac);
			if (!alac)
				assert.ok(
					output.includes(` 00000000 00000000 00000000 ${count.toString(16).toUpperCase().padStart(16, "0")} `),
				);
			const roundTrip = await m4a(new Pages({ size: data.length }, data), signal);
			assert.equal(roundTrip.frames, count);
		}
		const before = f.reads.length;
		await assert.rejects(stream.window(13, AbortSignal.abort()), { name: "AbortError" });
		await assert.rejects(stream.window(f.frames, signal));
		assert.equal(f.reads.length, before);
	});
test("reject external data, encryption, invalid descriptions, timelines and out-of-bounds chunk tables before payload reads", async () => {
	for (const [key, delta, value] of [
		["url ", 4, 0],
		["mp4a", 0, 0x656e6361],
		["esds", 8, 0xffffffff],
		["stts", 16, 960],
		["stsz", 12, 0xffffffff],
		["stsz", 16, 0],
		["stsc", 20, 2],
		["co64", 12, 0],
		["co64", 24, 12],
		["elst", 16, 0xffffffff],
		["mdhd", 16, 48000],
		["stbl", -4, 4],
	]) {
		const f = fixture();
		f.moov.writeUInt32BE(value, f.moov.indexOf(key) + delta);
		await assert.rejects(f.open(), `${key} ${delta}`);
		assert.ok(f.reads.slice(1).every((offset) => offset >= f.moovAt));
	}
	const f = fixture();
	f.head.writeUInt32BE(0xffffffff, 24);
	await assert.rejects(f.open());
});

for (const alac of [false, true])
	test(`${alac ? "ALAC" : "AAC"} time window uses packet sizes above 4 GiB`, async () => {
		const f = fixture(alac),
			plans = [];
		const stream = await f.open((plan) => plans.push(plan));
		await stream.window(0, signal);
		const packets = Math.ceil((f.skip + 34 * stream.sampleRate) / f.block);
		assert.deepEqual(plans, [{ offset: f.start, end: f.start + 300 * packets - (packets % 2) }]);
	});
