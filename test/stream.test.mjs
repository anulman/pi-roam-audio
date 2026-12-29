import assert from "node:assert/strict";
import test from "node:test";
import { offerOutput } from "../lease.ts";

const tick = () => new Promise((r) => setImmediate(r));
function fixture(t, frames = 8000 * 15 + 3120) {
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
	Object.assign(globalThis, { document: doc, window: new EventTarget() });
	const starts = [],
		pending = [],
		levels = [],
		connected = new Set();
	const ctx = Object.assign(new EventTarget(), {
		state: "running",
		currentTime: 0,
		sampleRate: 48000,
		destination: {},
		createGain() {
			return {
				gain: {
					setTargetAtTime(value) {
						levels.push(value);
					},
				},
				connect() {},
				disconnect() {},
			};
		},
		createBuffer(channels, length, sampleRate) {
			const planes = Array.from({ length: channels }, () => new Float32Array(length));
			return { getChannelData: (i) => planes[i], length, sampleRate };
		},
		createBufferSource() {
			return {
				connect() {
					connected.add(this);
				},
				start(at) {
					this.at = at;
					this.stale = this.onended;
					starts.push(this);
				},
				stop(at) {
					if (at !== undefined) return;
					this.stopped = true;
				},
				disconnect() {
					connected.delete(this);
				},
			};
		},
	});
	const h = offerOutput(ctx, { closed() {} }, { decoding: false }, () => {});
	t.after(() => h.revoke());
	const command = new AbortController();
	const source = {
		sampleRate: 8000,
		channels: 2,
		frames,
		async read(first, count, signal) {
			pending.push({ first, count, signal });
			return [new Float32Array(count).fill(0.25), new Float32Array(count).fill(-0.5)];
		},
	};
	const o = h.output;
	return {
		starts,
		pending,
		levels,
		connected,
		o,
		ctx,
		source,
		command,
		state(value) {
			ctx.state = value;
			ctx.dispatchEvent(new Event("statechange"));
		},
		hide() {
			doc.visibilityState = "hidden";
			doc.dispatchEvent(new Event("visibilitychange"));
		},
		prepare: (token, offset) => o.stream(source, command.signal, token, offset),
		finish(node) {
			ctx.currentTime = node.at + node.buffer.length / source.sampleRate;
			node.onended();
		},
	};
}
test("explicit hidden stream: six bounded buffers, one gain and exact audio-clock tail, no deadline after start", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const f = fixture(t, 8000 * 1200 + 1);
	f.hide();
	await assert.rejects(f.prepare());
	const token = f.o.requestStart(f.command.signal);
	const track = await f.prepare(token, 1180.125);
	const log = [];
	assert(
		!track.play(
			1180.125,
			() => {},
			() => {},
		),
	);
	assert(track.gain(0.2));
	assert(
		track.play(
			1180.125,
			() => log.push("done"),
			() => log.push("lost"),
			undefined,
			token,
		),
	);
	await tick();
	t.mock.timers.tick(30000);
	assert.equal(f.starts.length, 6);
	assert.equal(f.pending.length, 6);
	assert.equal(f.pending[0].first, 1180 * 8000 + 1000);
	assert(!f.o.usePrepared?.(f.command.signal, token));
	assert(!token.finish());
	f.ctx.currentTime = 0.625;
	assert.equal(track.position(), 1180.725);
	track.quiet(false);
	assert.deepEqual(f.levels, [0.2, 1]);
	let next = 1180 * 8000 + 1000;
	for (const [i, node] of f.starts.entries()) {
		assert.equal(node.at, 0.025 + i);
		assert.equal(node.buffer.getChannelData(1)[0], -0.5);
		assert.equal(f.pending[i].first, next);
		next += node.buffer.length;
		assert(f.connected.size <= 6);
		f.finish(node);
		node.stale();
		await tick();
	}
	assert.equal(next, f.source.frames);
	assert.equal(f.connected.size, 0);
	assert.deepEqual(log, ["done"]);
	assert.equal(track.position(), track.duration);
	assert(f.pending[0].signal.aborted);
});
for (const loss of ["pause", "grant", "context", "command", "timeout", "visible"])
	test(`cancel stream preparation on ${loss}`, async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
		const f = fixture(t);
		f.hide();
		const token = f.o.requestStart(f.command.signal);
		let read;
		f.source.read = (_i, _n, signal) => {
			read = signal;
			return new Promise(() => {});
		};
		const job = f.prepare(token);
		if (loss === "context") f.state("suspended");
		else if (loss === "timeout") t.mock.timers.tick(10000);
		else if (loss === "grant") f.o.revoke();
		else if (loss === "visible") {
			document.visibilityState = "visible";
			document.dispatchEvent(new Event("visibilitychange"));
		} else if (loss === "command") f.o.requestStart(new AbortController().signal);
		else f.command.abort();
		assert(read.aborted);
		await assert.rejects(job);
		assert(!f.starts.length);
	});
test("backpressure includes pending read, canceled seek cannot schedule over a new play", async (t) => {
	const f = fixture(t);
	const track = await f.prepare();
	const original = f.source.read;
	let stale;
	f.source.read = (...args) =>
		new Promise((resolve) => {
			stale = () => resolve(original(...args));
		});
	assert(
		track.play(
			0,
			() => {},
			() => {},
		),
	);
	await tick();
	assert.equal(f.starts.length, 1);
	f.ctx.currentTime = 0.525;
	track.pause();
	assert.equal(track.position(), 0.5);
	assert(f.starts[0].stopped);
	assert(f.pending[0].signal.aborted);
	f.source.read = original;
	assert(
		track.play(
			2.25,
			() => {},
			() => {},
		),
	);
	await tick();
	stale();
	await tick();
	assert.equal(f.starts.length, 7);
	assert.equal(f.pending[1].first, 18000);
	assert.equal(track.position(), 2.25);
	f.command.abort();
	for (const node of f.starts) node.stale();
	assert(!f.connected.size);
});
test("hold aborts a read and returns on the same audio clock without duplicate scheduling", async (t) => {
	const f = fixture(t);
	const track = await f.prepare();
	const original = f.source.read;
	const log = [];
	f.source.read = () => new Promise(() => {});
	track.play(
		0,
		() => log.push("ended"),
		() => log.push("lost"),
		(v) => log.push(v),
	);
	f.hide();
	f.state("suspended");
	assert(f.pending[0].signal.aborted);
	f.source.read = original;
	f.state("running");
	await tick();
	assert.deepEqual(log, [true, false]);
	assert.equal(f.starts.length, 6);
	assert.equal(f.starts[1].at, 1.025);
	f.o.revoke();
	assert.deepEqual(log, [true, false, "lost"]);
	assert(!f.connected.size);
});
test("underrun is a terminal interruption, not a skip or delayed replay", async (t) => {
	const f = fixture(t);
	const track = await f.prepare();
	const original = f.source.read;
	let wake;
	f.source.read = (...args) =>
		new Promise((resolve) => {
			wake = () => resolve(original(...args));
		});
	const log = [];
	track.play(
		0,
		() => log.push("ended"),
		(reason) => log.push(reason),
	);
	f.finish(f.starts[0]);
	wake();
	await tick();
	assert.deepEqual(log, ["blocked"]);
	assert(Math.abs(track.position() - 1) < 1e-10);
	assert.equal(f.starts.length, 1);
});
test("refuse invalid metadata and malformed PCM, then release budget for a fresh start", async (t) => {
	const f = fixture(t);
	for (const changes of [
		{ sampleRate: 1 },
		{ frames: Infinity },
		{ frames: 1e12 },
		{ channels: 3 },
		{ read: async () => [new Float32Array(1)] },
		{ read: async () => [new Float32Array(8000), new Float32Array(8000).fill(NaN)] },
	])
		await assert.rejects(f.o.stream({ ...f.source, ...changes }, f.command.signal));
	assert(!f.pending.length);
	const track = await f.prepare();
	await assert.rejects(f.prepare());
	track.dispose();
	assert(f.pending[0].signal.aborted);
});
for (const reason of ["hidden", "stale", "suspended"])
	test(`an unstarted seek cannot wake after ${reason}`, async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
		const f = fixture(t);
		const track = await f.prepare();
		const original = f.source.read;
		let resolve;
		const log = [];
		f.source.read = (...args) =>
			new Promise((r) => {
				resolve = () => r(original(...args));
			});
		assert(
			track.play(
				3,
				() => log.push("end"),
				(why) => log.push(why),
			),
		);
		if (reason === "hidden") f.hide();
		else if (reason === "stale") t.mock.timers.tick(10000);
		else f.state("suspended");
		resolve();
		await tick();
		assert(!f.starts.length);
		assert.equal(log.length, 1);
		assert.equal(track.position(), 3);
	});
