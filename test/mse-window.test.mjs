import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Demand } from "../mse-pump.ts";
import { page } from "../mse-read.ts";
import { rolling } from "../mse-window.ts";

async function until(done) {
	for (let n = 0; n < 200 && !done(); n++) await wait(5);
	assert(done());
}
function fixture(t, read) {
	const stop = new AbortController(),
		grant = new AbortController(),
		playlist = new Demand();
	t.after(() => stop.abort());
	const audio = Object.assign(new EventTarget(), { playbackRate: 1, paused: false });
	const calls = [];
	const source = {
		size: 200 * page,
		mime: "audio/flac",
		windowLease: () => ({ signal: grant.signal, active: () => true }),
		async read(offset, n, signal, purpose) {
			assert(!signal.aborted && n === page);
			calls.push({ offset, signal, purpose });
			return read ? read(offset, signal) : new Uint8Array(n);
		},
	};
	const file = rolling(source, new Uint8Array(page), stop.signal, audio, playlist);
	return { stop, grant, playlist, audio, calls, file, source };
}
test("cap rolls without refetching a full forward window or looping at capacity", async (t) => {
	const { calls, file, stop } = fixture(t);
	file.advance({ offset: 0, end: 180 * page });
	assert.equal(calls.length, 0);
	await until(() => calls.length >= 79);
	await wait(15);
	assert.equal(calls.length, 79);
	file.advance({ offset: page, end: 180 * page });
	await until(() => calls.length >= 80);
	await wait(15);
	assert.deepEqual(
		calls.map((c) => c.offset),
		Array.from({ length: 80 }, (_, i) => (i + 1) * page),
	);
	await file.read(page, page, stop.signal);
	assert.equal(calls.length, 80);
	await file.read(0, page, stop.signal);
	assert.equal(calls.length, 81);
});
test("one outstanding request, demand joins it or preempts it; no caching after revoke", async (t) => {
	const gate = Promise.withResolvers();
	const { calls, file, stop, grant } = fixture(t, async (offset) => {
		if (offset === page) await gate.promise;
		return new Uint8Array(page);
	});
	file.advance({ offset: 0, end: 2 * page });
	await until(() => calls.length === 1);
	const read = file.read(page, page, stop.signal);
	gate.resolve();
	await read;
	assert.equal(calls.length, 1);
	grant.abort();
	await file.read(page, page, stop.signal);
	assert.equal(calls.length, 2);
});
for (const event of ["hold", "pause", "seeking", "revoke", "dispose", "demand"])
	test(`pending window discarded on ${event}`, async (t) => {
		const gate = Promise.withResolvers();
		const { calls, file, stop, grant, playlist, audio } = fixture(t, async (offset) => {
			if (offset === page) await gate.promise;
			return new Uint8Array(page);
		});
		file.advance({ offset: 0, end: 8 * page });
		await until(() => calls.length === 1);
		if (event === "demand") await file.read(9 * page, page, stop.signal);
		else if (event === "revoke") grant.abort();
		else if (event === "dispose") stop.abort();
		else (event === "hold" ? playlist : audio).dispatchEvent(new Event(event));
		assert(calls[0].signal.aborted);
		gate.resolve();
		if (event === "demand") stop.abort();
		await wait(10);
		assert.equal(calls.length, event === "demand" ? 2 : 1);
	});

test("post-gap playback gets a fresh lease, not the old bytes; unleased sources are unchanged", async (t) => {
	const { source, audio, playlist, stop, grant, calls } = fixture(t);
	const head = new Uint8Array(page);
	delete source.windowLease;
	assert.equal(rolling(source, head, stop.signal, audio, playlist), source);
	let live = grant;
	source.windowLease = () => ({ signal: live.signal, active: () => true });
	const file = rolling(source, head, stop.signal, audio, playlist);
	await file.read(page, page, stop.signal);
	grant.abort();
	playlist.dispatchEvent(new Event("hold"));
	live = new AbortController();
	playlist.dispatchEvent(new Event("resume"));
	file.advance({ offset: page, end: 3 * page });
	await until(() => calls.length >= 3);
	assert.deepEqual(
		calls.map((c) => c.offset),
		[page, page, 2 * page],
	);
});
