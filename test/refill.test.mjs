import assert from "node:assert/strict";
import test from "node:test";
import { bindDiagnosticSink, diagnosticCodes, samplePending } from "../diagnostics.ts";
import { page, raw } from "../mse-read.ts";

function record(t) {
	const controller = new AbortController();
	t.after(() => controller.abort());
	const events = [];
	assert(bindDiagnosticSink((code) => events.push(code), controller.signal));
	return { events, stop: () => controller.abort() };
}
test("monitoring preserves pull backpressure and reads exact offsets from the selected provider", async (t) => {
	const calls = [];
	const file = {
		size: 3 * page + 4,
		async read(at, n, signal, purpose) {
			signal.throwIfAborted();
			calls.push([at, n, purpose]);
			return new Uint8Array(n).fill(at / page);
		},
	};
	const reader = raw(file, page, new AbortController().signal, "prefetch");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(calls, []);
	const { events } = record(t);
	for (let i = 1; i <= 3; i++) {
		const chunk = await reader.read();
		assert.equal(chunk.value[0], i);
		assert.equal(calls.length, i);
	}
	assert.deepEqual(calls, [
		[page, page, "prefetch"],
		[page * 2, page, "prefetch"],
		[page * 3, 4, "prefetch"],
	]);
	assert.deepEqual(events, ["audio.read.prefetch", "audio.read.prefetch-ok", "audio.more.read"]);
	assert((await reader.read()).done);
});
test("a held provider is observable, but a late reply cannot enter another capture", async (t) => {
	const prior = record(t);
	const held = Promise.withResolvers();
	const lifetime = new AbortController();
	const read = raw(
		{
			size: 1,
			read() {
				return held.promise;
			},
		},
		0,
		lifetime.signal,
		"warm",
	).read();
	await new Promise((resolve) => setImmediate(resolve));
	samplePending();
	samplePending();
	assert.deepEqual(prior.events, ["audio.read.warm", "audio.pending.warm"]);
	prior.stop();
	const current = record(t);
	lifetime.abort();
	held.resolve(new Uint8Array(1));
	await assert.rejects(read, { name: "AbortError" });
	samplePending();
	assert.deepEqual(current.events, []);
});
test("read failures are fixed codes and the registry stays in PlugDebug bounds", async (t) => {
	const { events } = record(t);
	const file = {
		size: 1,
		async read() {
			return new Uint8Array(0);
		},
	};
	await assert.rejects(raw(file, 0, new AbortController().signal).read(), /Short provider range/);
	assert.deepEqual(events, ["audio.read.current", "audio.read.current-failed"]);
	assert.equal(new Set(diagnosticCodes).size, diagnosticCodes.length);
	assert(
		diagnosticCodes.length <= 256 &&
			diagnosticCodes.every((c) => c.length <= 72 && /^audio(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/.test(c)),
	);
});
