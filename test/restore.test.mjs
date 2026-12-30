import assert from "node:assert/strict";
import test from "node:test";
import { Playlist } from "../mse.ts";
import { MseGain } from "../mse-gain.ts";
import { setup } from "./driver-fixture.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
function silence() {
	const frames = 8192;
	const encoder = new MseGain({ sampleRate: 8000, depth: 16, channels: 1, block: 64, frames });
	const head = Buffer.alloc(42);
	head.write("fLaC");
	head.writeUInt32BE(0x80000022, 4);
	head.writeUInt16BE(64, 8);
	head.writeUInt16BE(64, 10);
	head.writeUInt32BE((8000 << 12) | (15 << 4), 18);
	head.writeUInt32BE(frames, 22);
	const packets = encoder.pack({ start: 0, count: frames, pcm: [new Int32Array(frames)] });
	const bytes = Buffer.concat([head, ...packets.map((p) => p.data)]);
	return {
		id: "a",
		title: "a",
		size: bytes.length,
		mime: "audio/flac",
		async read(at, n) {
			return bytes.subarray(at, at + n);
		},
	};
}
const current = silence();
async function open(t, managed, offset, muted = false) {
	const { client, frame, el, grant, log } = setup();
	t.after(() => grant.abort());
	const updates = [],
		seeks = [];
	const buffer = Object.assign(new EventTarget(), {
		buffered: { length: 0 },
		appendBuffer(data) {
			updates.push(Buffer.from(data));
		},
		remove() {
			updates.push(null);
		},
	});
	class Source extends EventTarget {
		static isTypeSupported() {
			return true;
		}
		addSourceBuffer() {
			return buffer;
		}
	}
	if (managed) window.ManagedMediaSource = Source;
	else {
		globalThis.MediaSource = Source;
		t.after(() => delete globalThis.MediaSource);
	}
	let source;
	t.mock.method(URL, "createObjectURL", (s) => {
		source = s;
		return "blob:stream";
	});
	const queue = new Playlist();
	frame.queue = queue;
	frame.open = queue.open.bind(queue);
	const pending = Promise.withResolvers();
	Object.assign(el, {
		muted,
		block: pending.promise,
		hasAttribute: () => true,
		addTextTrack: () => new EventTarget(),
	});
	let time = 0;
	Object.defineProperty(el, "currentTime", {
		get: () => time,
		set: (v) => {
			if (!el.src) return;
			seeks.push(v);
			time = v;
			el.seeking = true;
			el.dispatchEvent(new Event("seeking"));
		},
	});
	assert(client.dispatch({ type: "play", selection: { current }, offset }));
	assert.deepEqual(log, ["gesture"]);
	assert.deepEqual(seeks, []);
	source.dispatchEvent(new Event("sourceopen"));
	await tick();
	el.dispatchEvent(new Event("loadedmetadata"));
	assert.equal(client.snapshot().position, offset);
	assert.equal(updates.shift().toString("ascii", 4, 8), "ftyp");
	buffer.dispatchEvent(new Event("updateend"));
	await tick();
	assert.deepEqual(seeks, []);
	const media = updates.shift();
	const first = media.readUInt32BE(media.indexOf("tfdt") + 12);
	const run = media.indexOf("trun");
	let end = first;
	for (let i = 0; i < media.readUInt32BE(run + 8); i++) end += media.readUInt32BE(run + 16 + 8 * i);
	assert(first <= offset * 8000 && end > offset * 8000);
	assert.equal(el.muted, muted || (offset > 0 && first === 0));
	buffer.buffered = { length: 1, start: () => first / 8000, end: () => end / 8000 };
	return {
		client,
		el,
		seeks,
		updates,
		buffer,
		grant,
		async finish() {
			buffer.dispatchEvent(new Event("updateend"));
			await tick();
		},
	};
}
for (const managed of [false, true]) {
	for (const offset of [0, 0.003, 0.10399, 0.41])
		test(`${managed ? "ManagedMediaSource" : "MediaSource"} starts at ${offset} after its first media update`, async (t) => {
			const f = await open(t, managed, offset);
			if (offset === 0.003) {
				f.el.dispatchEvent(new Event("seeked"));
				assert(f.el.muted);
			}
			await f.finish();
			assert.deepEqual(f.seeks, offset ? [offset] : []);
			assert.equal(f.updates.length, 1);
			assert.ok(f.updates[0]);
			f.el.seeking = false;
			f.el.dispatchEvent(new Event("seeked"));
			assert.equal(f.el.muted, false);
		});
}
for (const action of ["abort", "error", "pause", "stop", "revoke", "seek", "gap", "muted"])
	test(`start packet: ${action}`, async (t) => {
		const f = await open(t, true, 0.003, action === "muted");
		if (action === "gap") f.buffer.buffered = { length: 0 };
		if (action === "error" || action === "abort") f.buffer.dispatchEvent(new Event(action));
		if (action === "pause" || action === "stop") assert(f.client.dispatch({ type: action }));
		if (action === "revoke") f.grant.abort();
		if (action === "seek") assert(f.client.dispatch({ type: "seek", position: 0.62 }));
		await f.finish();
		assert.deepEqual(
			f.seeks.filter((v) => v > 0),
			action === "seek" ? [0.62] : action === "muted" ? [0.003] : [],
		);
		if (action === "pause") assert.equal(f.client.snapshot().position, 0.003);
		if (action === "seek" || action === "muted") {
			f.el.seeking = false;
			f.el.dispatchEvent(new Event("seeked"));
		} else assert(f.el.paused);
		assert.equal(f.el.muted, action === "muted");
	});
