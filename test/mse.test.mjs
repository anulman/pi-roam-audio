import assert from "node:assert/strict";
import test from "node:test";
import { bindDiagnosticSink } from "../diagnostics.ts";
import { Playlist, UnsupportedStream } from "../mse.ts";

function manager(t) {
	class ManagedMediaSource extends EventTarget {
		static isTypeSupported() {
			return true;
		}
	}
	globalThis.window = { ManagedMediaSource };
	let source;
	t.mock.method(URL, "createObjectURL", (value) => {
		source = value;
		return "blob:example";
	});
	const attributes = new Set();
	const audio = {
		hasAttribute: (k) => attributes.has(k),
		setAttribute: (k) => attributes.add(k),
		removeAttribute: (k) => attributes.delete(k),
	};
	const queue = new Playlist();
	const stages = [];
	const file = { mime: "audio/flac", size: 1024, read: async () => new Uint8Array(1024) };
	let errors = 0;
	function open() {
		const stop = new AbortController();
		queue.open(
			file,
			stop.signal,
			audio,
			() => errors++,
			(stage) => stages.push(stage),
		);
		return stop;
	}
	return {
		queue,
		file,
		open,
		attributes,
		stages,
		get source() {
			return source;
		},
		get errors() {
			return errors;
		},
	};
}
for (const inherited of [false, true])
	test(`Managed stream holds the native disable-remote attribute, inherited=${inherited}`, (t) => {
		const f = manager(t);
		if (inherited) f.attributes.add("disableremoteplayback");
		const stop = f.open();
		assert(f.attributes.has("disableremoteplayback"));
		stop.abort();
		assert.equal(f.attributes.has("disableremoteplayback"), inherited);
		f.source.dispatchEvent(new Event("sourceclose"));
		assert.equal(f.errors, 0);
	});
test("unsupported format rejects before opening, unexpected source close fails once", (t) => {
	const f = manager(t);
	f.file.mime = "audio/wav";
	assert.throws(f.open, UnsupportedStream);
	f.file.mime = "audio/flac";
	const stop = f.open();
	f.source.dispatchEvent(new Event("sourceclose"));
	f.source.dispatchEvent(new Event("sourceclose"));
	assert.equal(f.errors, 1);
	stop.abort();
});
test("cancel a promoted but unfinished neighbor, then open with fresh bytes", async (t) => {
	const f = manager(t);
	const pulls = [];
	f.file.read = (_pos, _n, signal) => {
		const pending = Promise.withResolvers();
		pulls.push({ signal, pending });
		return pending.promise;
	};
	f.queue.select({ current: { mime: "audio/wav" }, next: f.file });
	f.queue.playing(true);
	const tick = () => new Promise((r) => setImmediate(r));
	await tick();
	assert.equal(pulls.length, 1);
	f.queue.select({ current: f.file });
	const first = f.open();
	f.source.dispatchEvent(new Event("sourceopen"));
	await tick();
	assert.equal(pulls.length, 1);
	first.abort();
	assert(pulls[0].signal.aborted);
	const second = f.open();
	f.source.dispatchEvent(new Event("sourceopen"));
	await tick();
	assert.equal(pulls.length, 2);
	pulls[0].pending.resolve(new Uint8Array(1024));
	await tick();
	assert.equal(f.errors, 0);
	assert.deepEqual(f.stages, ["header", "header"]);
	pulls[1].pending.reject(Error("provider denied"));
	await tick();
	assert.equal(f.errors, 1);
	second.abort();
});

test("early Managed Media Source demand is visible without opening or waking the pump", (t) => {
	const f = manager(t);
	const capture = new AbortController();
	t.after(() => capture.abort());
	const events = [];
	bindDiagnosticSink((code) => events.push(code), capture.signal);
	const stop = f.open();
	f.source.dispatchEvent(new Event("startstreaming"));
	stop.abort();
	f.source.dispatchEvent(new Event("endstreaming"));
	assert.deepEqual(events, ["audio.stream.page-managed", "audio.mms.startstreaming"]);
	assert.deepEqual(f.stages, []);
});

test("Voice retains the managed queue target when joining and leaving music", () => {
	const queue = new Playlist();
	for (const active of [false, true, false, true]) {
		queue.voice(active);
		assert.deepEqual(queue.policy, { ahead: 0.34, refill: 0.27 });
	}
});

test("inline lead covers the same wall time at every supported speed", () => {
	const queue = new Playlist();
	for (const rate of [0.5, 0.75, 1, 1.5, 2]) {
		assert.equal(queue.lead(rate, "ahead"), 0.34 * rate);
		assert.equal(queue.lead(rate, "refill"), 0.27 * rate);
	}
	assert.equal(queue.lead(0, "refill"), 0.27);
});

test("skip lazy neighbors until selected", async (t) => {
	const f = manager(t);
	let calls = 0;
	f.file.size = 0;
	f.file.resolve = async () => {
		calls++;
		return 1024;
	};
	f.file.read = async () => {
		calls++;
		throw Error("unexpected");
	};
	f.queue.select({ current: { mime: "audio/wav" }, next: f.file });
	f.queue.playing(true);
	await new Promise((r) => setImmediate(r));
	assert.equal(calls, 0);
});
