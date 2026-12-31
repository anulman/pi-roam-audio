import assert from "node:assert/strict";
import test from "node:test";
import { frame } from "../mse-frame.ts";
import { page } from "../mse-read.ts";
import { acceptsWave, openRange, waveMime } from "../mse-wave.ts";

function fixture(depth = 24, channels = 2, rate = 48000, frames = rate * 601) {
	const stride = (channels * depth) / 8,
		size = 44 + frames * stride;
	const header = Buffer.alloc(44);
	header.write("RIFF");
	header.writeUInt32LE(size - 8, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(channels, 22);
	header.writeUInt32LE(rate, 24);
	header.writeUInt32LE(rate * stride, 28);
	header.writeUInt16LE(stride, 32);
	header.writeUInt16LE(depth, 34);
	header.write("data", 36);
	header.writeUInt32LE(size - 44, 40);
	const calls = [];
	const values = Buffer.alloc(stride);
	for (let i = 0; i < channels; i++) values.writeIntLE((i ? -1 : 1) * 2 ** (depth - 2), (i * depth) / 8, depth / 8);
	const slice = (offset, n) => {
		const data = Buffer.alloc(n);
		for (let i = 0; i < n; i++) {
			const at = offset + i;
			data[i] = at < 44 ? header[at] : values[(at - 44) % stride];
		}
		return data;
	};
	const file = {
		size,
		mime: waveMime,
		async read(offset, n, signal) {
			signal.throwIfAborted();
			assert(offset >= 0 && n <= page && offset + n <= size);
			calls.push(offset);
			return slice(offset, n);
		},
	};
	return {
		header,
		file,
		calls,
		first: () => slice(0, Math.min(page, size)),
		format: { depth, channels, sampleRate: rate, frames, block: 512 },
	};
}
const signal = () => new AbortController().signal;
function samples(segment, format) {
	const data = Buffer.from(segment.data);
	return frame(data.subarray(data.readUInt32BE() + 8), format).pcm;
}

test("WAV preflight and actual decoder agree on the complete PCM profile", async () => {
	const { header, file } = fixture();
	assert(acceptsWave(header, file.size));
	assert(!acceptsWave(header, file.size - 1));
	assert(!acceptsWave(header.subarray(0, 43), file.size));
	for (let i = 0; i < 44; i++) {
		const bad = Buffer.from(header);
		bad[i] ^= 255;
		assert(!acceptsWave(bad, file.size));
		await assert.rejects(openRange(file, bad, signal()));
	}
	for (const f of [
		fixture(32),
		fixture(8),
		fixture(16, 3),
		fixture(16, 1, 96000),
		fixture(16, 2, 12345),
		fixture(16, 1, 8000, 15),
	])
		assert(!acceptsWave(f.header, f.file.size));
	const unaligned = file.size - 1;
	header.writeUInt32LE(unaligned - 8, 4);
	header.writeUInt32LE(unaligned - 44, 40);
	assert(!acceptsWave(header, unaligned));
});
for (const depth of [16, 24])
	for (const channels of [1, 2])
		test(`PCM ${depth} bit ${channels} channel seeks directly and preserves signed samples`, async () => {
			const { file, first, calls, format } = fixture(depth, channels, 48000, 48000 * 901 + 1);
			const life = signal();
			const track = await openRange(file, first(), life);
			assert(file.size > 64 * 1024 * 1024);
			for (const at of [0, 850, 6, 900.99999]) {
				const seg = await track.segment(at, life, false, true);
				assert(seg.start <= at && seg.end > at);
				assert.equal(seg.last, at > 900);
				const decoded = samples(seg, format);
				for (let c = 0; c < channels; c++) assert(decoded[c].every((x) => x === (c ? -1 : 1) * 2 ** (depth - 2)));
			}
			assert.equal(calls.length, 3);
			assert(calls[0] > file.size * 0.9);
			assert(calls[1] < file.size * 0.01);
		});
test("WAV inline gain ducks and recovers, even after nonsequential seeks", async () => {
	const { file, first, format } = fixture();
	let gain = 1;
	const life = signal();
	const track = await openRange(file, first(), life, () => gain);
	let at = 0;
	async function sample() {
		const seg = await track.segment(at, life);
		at = seg.end;
		return samples(seg, format)[0][0];
	}
	const full = await sample();
	gain = 0.2;
	for (let i = 0; i < 5; i++) await sample();
	assert(Math.abs((await sample()) / full - 0.2) < 0.001);
	gain = 1;
	for (let i = 0; i < 20; i++) await sample();
	assert((await sample()) / full > 0.999);
	gain = 0.2;
	at = 137;
	assert(Math.abs((await sample()) / full - 0.2) < 0.001);
});
test("WAV never publishes a segment after a pending provider read is cancelled", async () => {
	const { file, first } = fixture();
	const pending = Promise.withResolvers(),
		abort = new AbortController();
	file.read = () => pending.promise;
	const track = await openRange(file, first(), signal());
	const result = track.segment(300, abort.signal);
	abort.abort();
	pending.resolve(new Uint8Array(page));
	await assert.rejects(result, { name: "AbortError" });
});

test("WAV time horizon moves with the exact frame stride, including after reset", async () => {
	for (const depth of [16, 24])
		for (const channels of [1, 2]) {
			const { file, first } = fixture(depth, channels);
			const plans = [];
			const life = signal();
			const stream = await openRange({ ...file, advance: (plan) => plans.push(plan) }, first(), life);
			await stream.segment(0, life);
			stream.reset();
			await stream.segment(48, life);
			const rate = 48000 * channels * (depth / 8);
			assert.deepEqual(plans, [
				{ offset: 44, end: 44 + 34 * rate },
				{ offset: 44 + 48 * rate, end: 44 + 82 * rate },
			]);
		}
});
