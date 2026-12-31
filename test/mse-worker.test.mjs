import assert from "node:assert/strict";
import test from "node:test";
import { bindDiagnosticSink } from "../diagnostics.ts";
import { Playlist } from "../mse.ts";
import { Demand, pump } from "../mse-pump.ts";
import { page } from "../mse-read.ts";
import { script } from "../mse-script.ts";
import { bundle } from "./build-mse.mjs";

test("the packaged worker matches the shipped TypeScript", async () => {
	assert.equal(await bundle(), script);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t) {
	class Source extends EventTarget {
		static isTypeSupported() {
			return true;
		}
	}
	const workers = [],
		calls = [],
		events = [];
	class MockWorker {
		stopped = false;
		messages = [];
		constructor(url) {
			assert.equal(url, "/x/anulman.audio/stream/mse-v1.js");
			workers.push(this);
		}
		postMessage(data, transfer = []) {
			this.messages.push(structuredClone(data, { transfer }));
		}
		reply(data) {
			this.onmessage({ data });
		}
		terminate() {
			this.stopped = true;
		}
	}
	globalThis.window = {};
	globalThis.MediaSource = Source;
	globalThis.Worker = MockWorker;
	t.after(() => {
		delete globalThis.MediaSource;
		delete globalThis.Worker;
		delete globalThis.window;
	});
	t.mock.method(URL, "createObjectURL", () => "blob:main");
	t.mock.method(URL, "revokeObjectURL", () => {});
	const stop = new AbortController(),
		queue = new Playlist(),
		bytes = new Uint8Array(page);
	bytes[3] = 9;
	const audio = Object.assign(new EventTarget(), {
		paused: false,
		currentTime: 1,
		readyState: 4,
		playbackRate: 1,
		srcObject: null,
		muted: false,
	});

	const current = {
		title: "private",
		id: "secret",
		mime: "audio/flac",
		size: 3 * page,
		available: () => true,
		read: async (offset, length, signal, purpose) => {
			calls.push({ offset, length, signal, purpose });
			return bytes;
		},
	};
	queue.prepareWorker();
	queue.select({ current });
	const open = () =>
		queue.open(
			current,
			stop.signal,
			audio,
			() => events.push("failed"),
			(name) => events.push(name),
			1,
		);
	t.after(() => {
		stop.abort();
		queue.prepareWorker(false);
	});
	return {
		queue,
		audio,
		calls,
		events,
		current,
		workers,
		bytes,
		stop,
		open,
		worker: workers[0],
	};
}
const request = (epoch = 0) => ({ type: "read", epoch, id: 12, offset: page, length: page, purpose: "current" });
for (const reason of ["late handle", "unsupported", "attach rejected", "mismatched"]) {
	test(`Play can still attach the local source synchronously on ${reason}`, (t) => {
		const { audio, worker, open, calls } = fixture(t);
		if (reason !== "late handle")
			worker.reply(reason === "unsupported" ? { type: "error" } : { type: "ready", handle: {} });
		if (reason === "attach rejected")
			Object.defineProperty(audio, "srcObject", {
				set() {
					throw Error();
				},
			});
		if (reason === "mismatched") {
			let source = null;
			Object.defineProperty(audio, "srcObject", {
				get: () => source,
				set: (value) => {
					source = value && {};
				},
			});
		}
		assert.equal(open(), "blob:main");
		assert(!audio.srcObject);
		assert.equal(calls.length, 0);
	});
}
test("one handle per selection; only file size and private copies cross the boundary", async (t) => {
	const { audio, worker, open, bytes, stop, calls, events, workers } = fixture(t);
	const handle = {};
	worker.reply({ type: "ready", handle });
	assert.equal(open(), handle);
	assert.equal(audio.srcObject, handle);
	await settle();
	worker.reply(request());
	await settle();
	assert.equal(calls.length, 2);
	assert.equal(workers.length, 1);
	const keys = worker.messages.map((m) => Object.keys(m).sort().join(","));
	assert.deepEqual(keys, ["managed,type", "initial,inline,tick,type", "data,size,type", "data,id,type"]);
	assert.equal(bytes.byteLength, page);
	assert.equal(worker.messages.at(-1).data[3], 9);
	stop.abort();
	assert(worker.stopped);
	assert.equal(audio.srcObject, null);
	worker.reply({ type: "land", epoch: 0, at: 8 });
	worker.reply(request());
	worker.reply({ type: "error" });
	assert.equal(audio.currentTime, 1);
	assert.equal(calls.length, 2);
	assert.deepEqual(events, []);
});
test("a held stream cannot read on route release before Music revalidation and clock thaw", async (t) => {
	const f = fixture(t);
	const { queue, audio, worker, calls, current } = f;
	worker.reply({ type: "ready", handle: {} });
	f.open();
	await settle();
	let available = false;
	current.available = () => available;
	queue.quarantine(true);
	audio.playbackRate = 0;
	queue.quarantine(false);
	const ask = () => worker.reply(request(worker.messages.at(-1).tick.epoch));
	assert(worker.messages.at(-1).tick.held);
	ask();
	available = true;
	ask();
	await settle();
	assert.equal(calls.length, 1);
	assert(!worker.messages.some((m) => m.type === "page"));
	audio.playbackRate = 1;
	audio.dispatchEvent(new Event("ratechange"));
	ask();
	await settle();
	assert.equal(calls.length, 2);
	assert(worker.messages.at(-1).data);
});
for (const op of ["pause", "seeking", "hold", "stop"]) {
	test(`${op} invalidates pending provider transfer and late worker reads`, async (t) => {
		const { open, audio, worker, queue, current, stop } = fixture(t);
		worker.reply({ type: "ready", handle: {} });
		open();
		await settle();
		const deferred = Promise.withResolvers();
		let pending,
			reads = 0;
		current.read = (_offset, _n, signal) => {
			pending = signal;
			reads++;
			return deferred.promise;
		};
		worker.reply(request());
		if (op === "hold") queue.quarantine(true);
		else if (op === "stop") stop.abort();
		else audio.dispatchEvent(new Event(op));
		assert(pending.aborted);
		worker.reply(request());
		deferred.resolve(new Uint8Array(page));
		await settle();
		assert.equal(reads, 1);
		assert(!worker.messages.some((m) => m.type === "page"));
	});
}
for (const op of ["silence", "land"]) {
	test(`failed ${op} fails stream rather than hanging`, async (t) => {
		const { audio, worker, events, open } = fixture(t);
		worker.reply({ type: "ready", handle: {} });
		open();
		await settle();
		Object.defineProperty(audio, op === "land" ? "currentTime" : "muted", {
			get: () => false,
			set() {
				throw Error();
			},
		});
		worker.reply({ type: op, at: 7, epoch: 0 });
		assert.deepEqual(events, ["failed"]);
	});
}
test("no warm provider reads with unresolved length", async (t) => {
	const { queue, current, calls } = fixture(t);
	queue.select({ current, next: { ...current, size: 0 } });
	queue.playing(true);
	await settle();
	assert.equal(calls.length, 0);
});
for (const op of ["pause", "ratechange"])
	test(`trim excess predicted lead on ${op} without fetching or seeking`, async () => {
		const queue = new Demand(),
			life = new AbortController();
		const audio = Object.assign(new EventTarget(), {
			currentTime: 1,
			playbackRate: 1,
			paused: false,
			seeking: false,
			readyState: 4,
			ended: false,
		});
		const removed = [];
		const buffer = Object.assign(new EventTarget(), {
			buffered: { length: 1, start: () => 0, end: () => 1.96 },
			appendBuffer() {
				queueMicrotask(() => this.dispatchEvent(new Event("updateend")));
			},
			remove(at, end) {
				removed.push([at, end]);
				queueMicrotask(() => this.dispatchEvent(new Event("updateend")));
			},
		});
		const source = Object.assign(new EventTarget(), { addSourceBuffer: () => buffer });
		let failed = false,
			requests = 0;
		await pump(
			source,
			{
				audio,
				available: () => audio.playbackRate !== 0,
				promote: async () => ({
					config: new Uint8Array(),
					duration: 12,
					segment: async () => {
						requests++;
						throw Error();
					},
					reset() {},
				}),
				silence() {},
				cue() {},
			},
			life.signal,
			() => {
				failed = true;
			},
			() => {},
			() => 1,
			queue,
			0,
		);
		await settle();
		if (op === "ratechange") {
			queue.held = true;
			queue.dispatchEvent(new Event("hold"));
			audio.playbackRate = 0;
		} else audio.paused = true;
		audio.dispatchEvent(new Event(op));
		await settle();
		assert(!failed);
		assert.equal(requests, 0);
		assert.equal(audio.currentTime, 1);
		assert.deepEqual(removed, [[1.27, Infinity]]);
		life.abort();
	});

for (const outcome of ["closed", "error", "timeout"]) {
	test(`ended worker releases the element before retirement on ${outcome}`, async (t) => {
		const { audio, worker, open, stop, calls, events } = fixture(t);
		worker.reply({ type: "ready", handle: {} });
		open();
		await settle();
		t.mock.timers.enable({ apis: ["setTimeout"] });
		audio.ended = true;
		stop.abort();
		assert.equal(audio.srcObject, null);
		assert(!worker.stopped);
		const next = {};
		audio.srcObject = next;
		worker.reply(request());
		worker.reply({ type: "land", epoch: 0, at: 100 });
		worker.reply({ type: "stage", stage: "header" });
		assert.equal(calls.length, 1);
		assert.equal(audio.currentTime, 1);
		assert(!worker.stopped);
		if (outcome === "timeout") t.mock.timers.tick(500);
		else worker.reply({ type: outcome });
		assert(worker.stopped);
		assert.equal(audio.srcObject, next);
		assert.deepEqual(events, []);
	});
}

test("unexpected worker source closure still fails active playback", async (t) => {
	const { worker, open, events } = fixture(t);
	worker.reply({ type: "ready", handle: {} });
	open();
	await settle();
	worker.reply({ type: "closed" });
	assert.deepEqual(events, ["failed"]);
});
for (const pcmWave of [false, true])
	test(`PCM range checks worker capability before attaching: ${pcmWave}`, async (t) => {
		const { worker, queue, open, current, calls } = fixture(t);
		current.mime = "audio/wav; codecs=1";
		assert(queue.supports(current.mime));
		assert(!queue.supports("audio/wav"));
		const handle = {};
		worker.reply({ type: "ready", handle, pcmWave });
		assert.equal(open(), pcmWave ? handle : "blob:main");
		await settle();
		if (!pcmWave) {
			assert.equal(calls.length, 0);
			return;
		}
		const msg = worker.messages.find((m) => m.type === "head");
		assert.deepEqual(Object.keys(msg).sort(), ["data", "pcmWave", "size", "type"]);
		assert.equal(msg.pcmWave, true);
	});
for (const action of ["complete", "stop", "pause", "hold", "withdraw"])
	test(`bounded native decoding rechecks authorization on ${action}`, async (t) => {
		const { worker, current, open, audio, queue, stop, events } = fixture(t);
		const pending = Promise.withResolvers();
		const source = new Float32Array(1152).fill(0.5);
		const previous = globalThis.OfflineAudioContext;
		t.after(() => {
			if (previous) globalThis.OfflineAudioContext = previous;
			else delete globalThis.OfflineAudioContext;
		});
		globalThis.OfflineAudioContext = class {
			sampleRate = 48000;
			async decodeAudioData() {
				await pending.promise;
				return { sampleRate: 48000, numberOfChannels: 2, length: 1152, getChannelData: () => source };
			}
		};
		current.mime = "audio/mpeg";
		const handle = {};
		worker.reply({ type: "ready", handle, compressed: true });
		assert.equal(open(), handle);
		await settle();
		const head = worker.messages.find((m) => m.type === "head");
		assert.deepEqual(Object.keys(head).sort(), ["compressed", "data", "size", "type"]);
		assert.equal(head.compressed, "audio/mpeg");
		worker.reply({
			type: "decode",
			id: 7,
			epoch: 0,
			sampleRate: 48000,
			channels: 2,
			count: 1152,
			data: new Uint8Array(384),
		});
		if (action === "stop") stop.abort();
		if (action === "pause") {
			audio.paused = true;
			audio.dispatchEvent(new Event("pause"));
		}
		if (action === "hold") queue.quarantine(true);
		if (action === "withdraw") current.available = () => false;
		pending.resolve();
		await settle();
		const msgs = worker.messages.filter((m) => m.type === "samples");
		assert.equal(msgs.length, action === "complete" ? 1 : 0);
		assert.equal(source.length, 1152);
		assert.deepEqual(events, []);
		if (msgs.length) assert.deepEqual(msgs[0].samples, [source, source]);
	});

for (const outcome of ["ready", "late", "unsupported", "disposed"])
	test(`standalone range playback prepares one idle worker for a direct switch: ${outcome}`, async (t) => {
		const { worker, workers, audio, current, calls, queue, stop, open, events } = fixture(t);
		worker.reply({ type: "ready", handle: {} });
		open();
		await settle();
		queue.playing(true);
		queue.playing(true);
		await settle();
		const standby = workers[1];
		const handle = {};
		const ready = () => standby.reply({ type: "ready", handle });
		if (outcome === "ready" && standby) ready();
		if (outcome === "unsupported") standby.reply({ type: "error" });
		if (outcome === "disposed") {
			queue.prepareWorker(false);
			ready();
			assert(standby.stopped);
			assert.equal(calls.length, 1);
			return;
		}
		const next = { ...current, id: "second" };
		queue.select({ current: next });
		assert(worker.stopped);
		worker.reply(request());
		assert.equal(calls.length, 1);
		const input = queue.open(
			next,
			stop.signal,
			audio,
			() => events.push("failed"),
			() => {},
		);
		if (outcome === "late") ready();
		await settle();
		assert.equal(workers.length, 2);
		assert.deepEqual(workers[1].messages[0], { type: "prepare", managed: false });
		if (outcome === "ready") {
			assert.equal(input, handle);
			assert.equal(calls.length, 2);
			assert.equal(calls[1].purpose, "current");
			assert.deepEqual(
				standby.messages.map((m) => m.type),
				["prepare", "start", "head"],
			);
		} else {
			assert.equal(input, "blob:main");
			assert.equal(audio.srcObject, null);
			assert.equal(calls.length, 1);
		}
		assert.deepEqual(events, []);
	});

for (const edge of ["abort", "withdraw", "capture ended", "late ack"])
	test(`first range does not wait for worker reads or leak past ${edge}`, async (t) => {
		const { worker, stop, open, current, events } = fixture(t);
		const capture = new AbortController();
		t.after(() => capture.abort());
		const trace = [];
		assert(bindDiagnosticSink((code) => trace.push(code), capture.signal));
		const pending = Promise.withResolvers();
		let signal;
		current.read = (offset, count, life) => {
			assert.equal(offset, 0);
			assert.equal(count, page);
			signal = life;
			return pending.promise;
		};
		worker.reply({ type: "ready", handle: {} });
		open();
		await settle();
		assert(signal && !signal.aborted);
		if (edge === "abort") stop.abort();
		assert.equal(signal.aborted, edge === "abort");
		if (edge === "withdraw") current.available = () => false;
		if (edge === "capture ended") capture.abort();
		pending.resolve(new Uint8Array(page));
		await settle();
		worker.reply({ type: "started" });
		assert.equal(
			worker.messages.some((m) => m.type === "head"),
			edge === "late ack" || edge === "capture ended",
		);
		assert.deepEqual(events, edge === "withdraw" ? ["failed"] : []);
		assert.equal(trace.includes("audio.stream.worker-head"), edge === "late ack");
		assert.equal(trace.includes("audio.stream.worker-ack"), edge === "late ack" || edge === "withdraw");
	});

test("worker sends only timing hints, stale epochs cannot refill, transfer leaves private cache intact", async (t) => {
	const { current, calls, worker, open, stop } = fixture(t);
	current.windowLease = () => ({ signal: stop.signal, active: () => true });
	worker.reply({ type: "ready", handle: {} });
	open();
	await settle();
	assert(worker.messages.at(-1).rolling);
	const hint = { type: "advance", epoch: 1, plan: { offset: 0, end: 2 * page } };
	worker.reply(hint);
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(calls.length, 1);
	worker.reply({ ...hint, epoch: 0 });
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(calls[1].purpose, "prefetch");
	for (let i = 0; i < 2; i++) {
		worker.reply(request());
		await settle();
		assert.equal(worker.messages.at(-1).data[3], 9);
	}
	assert.equal(calls.length, 2);
});
