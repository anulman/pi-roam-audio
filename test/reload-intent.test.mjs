import assert from "node:assert/strict";
import test from "node:test";
import { choose, matches, sameIntent, save, take } from "../restore.ts";
import { scope, setup } from "./devices-fixture.mjs";

test("consume a reload snapshot only once, never on ordinary navigation", (t) => {
	const map = new Map();
	const nav = t.mock.method(performance, "getEntriesByType", () => [{ type: "reload" }]);
	Object.defineProperty(globalThis, "sessionStorage", {
		value: {
			setItem: (key, value) => map.set(key, value),
			getItem: (key) => map.get(key),
			removeItem: (key) => map.delete(key),
		},
		configurable: true,
	});
	const state = { ...scope, person: "alice", voice: "muted", music: { id: "bookmark", agent: true } };
	save(state);
	assert.deepEqual(take(), state);
	assert.equal(take(), undefined);
	const explicit = { ...state, input: "selected-mic", output: "selected-speaker" };
	save(explicit);
	assert.deepEqual(take(), explicit);
	assert(!sameIntent(explicit, { ...explicit, input: undefined }));
	assert(!sameIntent(explicit, { ...explicit, output: undefined }));
	for (const invalid of [{ input: 1 }, { output: "" }, { voice: undefined }]) {
		save({ ...explicit, ...invalid });
		assert.equal(take(), undefined);
	}
	const headset = { ...state, voice: "headset" };
	save(headset, true);
	assert.deepEqual(take(), headset);
	save(headset);
	assert.deepEqual(take(), state);
	const open = { ...state, voice: "open" };
	save(open);
	assert.deepEqual(take(), state);
	save(open, true);
	assert.deepEqual(take(), open);
	save(open);
	save(undefined);
	assert.equal(take(), undefined);
	save({ ...state, voice: true });
	assert.equal(take(), undefined);
	nav.mock.mockImplementation(() => [{ type: "navigate" }]);
	save(state);
	assert.equal(take(), undefined);
	assert.equal(map.size, 0);
	const old = globalThis.document;
	try {
		globalThis.document = { wasDiscarded: true };
		save(open, true);
		assert.deepEqual(take(), state);
	} finally {
		globalThis.document = old;
	}
});

test("only the current stopped adapter and matching saved queue are offered; agent tracks still need a grant", () => {
	const { hub, adapter, phase, calls, grant } = setup();
	adapter.muted = () => true;
	adapter.canStart = () => adapter.phase() === "stopped";
	phase("active");
	assert.equal(hub.checkpoint(scope).voice, "muted");
	adapter.muted = () => "headset";
	assert.equal(hub.checkpoint(scope).voice, "headset");
	assert.equal(hub.checkpoint({ ...scope, conversation: "other" }), undefined);
	const queue = {
		playing: () => ({ id: "opaque", agent: true }),
		ready: (id) => id === "opaque",
		play: () => assert.fail(),
		subscribe: () => () => {},
	};
	const port = hub.client(
		grant.signal,
		() => true,
		() => {},
	);
	port.attachResume(queue, grant.signal);
	const voice = hub.checkpoint(scope).voice;
	const music = queue.playing();
	assert.equal(hub.checkpoint(scope).music, undefined);
	phase("stopped");
	assert(!hub.resume(scope, voice, music).play);
	port.attachPlayer(() => () => true, grant.signal, scope);
	assert(!hub.checkpoint({ ...scope, conversation: "other" }));
	assert(!hub.resume(scope, voice, { ...music, id: "stale" }).play);
	const { start, play } = hub.resume(scope, voice, music);
	assert(play);
	assert.equal(start(new Event("click")), false);
	assert.deepEqual(calls, []);
	grant.abort();
	assert.deepEqual(hub.resume(scope, voice, music), { start: undefined, play: undefined });
});

test("same owner wins regardless of composer order; no transfer to another person, chat or ambiguous manual player", () => {
	const here = { ...scope, person: "alice" },
		other = { ...here, conversation: "other" };
	assert(!matches(here, { ...here, person: "bob" }));
	assert(!matches(here, other));
	const music = { agent: false, id: "local" };
	assert.deepEqual(
		choose([here, { ...here }], () => ({ music })),
		{ ...here, music },
	);
	for (const order of [
		[here, other],
		[other, here],
	]) {
		assert.deepEqual(
			choose(order, (owner) => (owner === here ? { voice: "muted", music } : { music })),
			{ ...here, voice: "muted", music },
		);
		assert.equal(
			choose(order, () => ({ music })),
			undefined,
		);
		assert.deepEqual(
			choose(order, (owner) => (owner === here ? { music } : undefined)),
			{ ...here, music },
		);
	}
});

test("active Voice in a background conversation outranks the foreground composer", () => {
	const { hub, adapter, phase } = setup();
	adapter.muted = () => true;
	phase("active");
	const other = { ...scope, session: "B" };
	const signal = new AbortController().signal;
	const second = hub.provider(signal, () => true);
	second.attachVoice({ ...adapter, scope: other, phase: () => "stopped" }, signal);
	assert.deepEqual(hub.activeVoice(), scope);
	assert.equal(hub.checkpoint(other), undefined);
	phase("stopped");
	assert(!hub.activeVoice());
});

test("only changes in owner, Voice, cue or permission need another checkpoint", () => {
	const state = { ...scope, person: "alice", voice: "open", music: { id: "a", agent: false } };
	assert(sameIntent(state, { ...state, music: { ...state.music } }));
	for (const edit of [
		{ person: "bob" },
		{ session: "second" },
		{ voice: "muted" },
		{ voice: undefined },
		{ music: { id: "b", agent: false } },
		{ music: { id: "a", agent: true } },
		{ music: undefined },
	])
		assert(!sameIntent(state, { ...state, ...edit }));
	assert(!sameIntent(state, undefined));
	assert(sameIntent(undefined, undefined));
});

test("fresh device authorization republishes only a surviving active Voice", () => {
	for (const outcome of ["active", "stopped", "revoked"]) {
		const { hub, adapter, phase, grant, calls } = setup();
		adapter.muted = () => true;
		phase("active");
		let saved = hub.checkpoint(scope);
		hub.addEventListener("change", () => {
			saved = hub.checkpoint(scope);
		});
		hub.suspend();
		assert.equal(saved, undefined);
		if (outcome === "revoked") grant.abort();
		if (outcome === "stopped") phase("stopped");
		hub.enable();
		assert.equal(saved?.voice, outcome === "active" ? "muted" : undefined);
		assert.deepEqual(calls, []);
	}
});
