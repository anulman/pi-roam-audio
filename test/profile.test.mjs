import assert from "node:assert/strict";
import test from "node:test";
import { acceptsFlac } from "../mse-flac.ts";

test("classify server FLAC before selecting the streaming decoder", () => {
	const bytes = new Uint8Array(42);
	const d = new DataView(bytes.buffer);
	d.setUint32(0, 0x664c6143);
	d.setUint32(4, 34);
	d.setUint16(8, 4096);
	d.setUint16(10, 4096);
	d.setUint32(22, 123456);
	const probe = (rate, channels = 2, depth = 24) => {
		d.setUint32(18, rate * 4096 + (channels - 1) * 512 + (depth - 1) * 16);
		return acceptsFlac(bytes);
	};
	for (const rate of [44100, 48000]) assert.equal(probe(rate), true);
	for (const rate of [88200, 96000, 192000]) assert.equal(probe(rate), false);
	assert.equal(probe(44100, 6), false);
	assert.equal(probe(48000, 2, 32), false);
	assert.equal(acceptsFlac(bytes.slice(0, 10)), false);
});
