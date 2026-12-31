import assert from "node:assert/strict";
import test from "node:test";
import { playing, setup } from "./driver-fixture.mjs";

for (const first of ["action", "context"])
	test(`native soft suspension retains position and controls; explicit Play first or second (${first})`, async () => {
		const f = setup();
		const lease = await playing(f);
		const title = f.media.metadata;
		const handler = f.handlers.get("play");
		assert.equal(title.title, "A");
		assert.equal(f.media.position.position, 34);
		f.transition("suspended");
		assert.equal(f.client.snapshot().phase, "suspended");
		assert.equal(f.el.paused, true);
		assert.equal(f.media.metadata, title);
		assert.equal(f.media.position.position, 34);
		assert.equal(f.handlers.get("play"), handler);
		if (first === "action") f.action("play");
		assert.equal(f.el.paused, true);
		f.transition("running");
		if (first === "context") {
			assert.equal(f.el.paused, true);
			f.action("play");
		}
		await Promise.resolve();
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.el.currentTime, 34);
		assert.deepEqual(f.log, ["gesture", "attach", "open", "play", "play"]);
		lease.cancel();
		assert.equal(f.el.paused, false);
		f.grant.abort();
		assert.equal(f.handlers.size, 0);
		assert.equal(f.media.metadata, null);
		assert.equal(f.el.paused, true);
	});
for (const reason of [
	"pause",
	"stop",
	"interrupt",
	"revoke",
	"close",
	"foreign",
	"visibility",
	"exit",
	"share-off",
	"seek",
	"expired",
	"lock-off",
	"change-source",
])
	test(`no stale Play after ${reason}`, async (t) => {
		const f = setup();
		const lease = await playing(f);
		f.transition("suspended");
		f.action("play");
		if (reason === "interrupt") f.transition("interrupted", f.session);
		if (reason === "revoke") f.grant.abort();
		if (reason === "exit") f.frame.dispose();
		if (reason === "close") lease.cancel();
		if (reason === "foreign") f.media.metadata = {};
		if (reason === "visibility") f.visibility("visible");
		if (reason === "share-off") f.client.dispatch({ ...f.settings, shared: false });
		if (reason === "lock-off") f.client.dispatch({ ...f.settings, lock: false });
		if (reason === "seek") f.action("seekto", { seekTime: 77 });
		if (reason === "expired") {
			const now = Date.now();
			t.mock.method(Date, "now", () => now + 10001);
		}
		if (reason === "pause" || reason === "stop") f.action(reason);
		if (reason === "change-source") f.action("nexttrack");
		f.transition("running");
		await Promise.resolve();
		assert.equal(f.el.paused, true);
		assert.equal(f.log.filter((x) => x === "play").length, 1);
		f.grant.abort();
	});

test("queued actions, explicit offsets, natural successor and same gain across sources", async () => {
	const f = setup();
	await playing(f);
	f.action("seekto", { seekTime: 91 });
	assert.equal(f.el.currentTime, 91);
	f.action("seekbackward", { seekOffset: 10 });
	assert.equal(f.el.currentTime, 81);
	f.action("pause");
	f.action("nexttrack");
	assert.equal(f.el.paused, true);
	assert.equal(f.media.metadata.title, "B");
	f.action("play");
	await Promise.resolve();
	assert.equal(f.el.src, "https://example.test/B");
	f.action("previoustrack");
	await Promise.resolve();
	assert.equal(f.media.metadata.title, "A");
	f.client.dispatch({ ...f.settings, quiet: true });
	f.el.ended = true;
	f.el.dispatchEvent(new Event("ended"));
	await Promise.resolve();
	assert.equal(f.media.metadata.title, "B");
	f.client.dispatch(f.settings);
	assert.deepEqual(f.levels, [1, 0.2, 1]);
	assert.equal(f.log.filter((x) => x === "attach").length, 1);
	f.grant.abort();
});
test("direct element gesture with no voice and fresh shared binding after stop", async () => {
	const f = setup();
	await Promise.resolve();
	assert.equal(f.play(), true);
	await Promise.resolve();
	assert.equal(f.client.snapshot().phase, "playing");
	assert.deepEqual(f.log, ["open", "play"]);
	f.client.dispatch({ type: "stop" });
	await playing(f);
	assert.deepEqual(f.log, ["open", "play", "cancel", "gesture", "attach", "open", "play"]);
	f.grant.abort();
});
test("late play completion cannot override pause", async () => {
	const f = setup();
	const granted = f.begin();
	granted.attach(f.ctx);
	await Promise.resolve();
	const deferred = Promise.withResolvers();
	f.el.block = deferred.promise;
	f.play();
	f.client.dispatch({ type: "pause" });
	deferred.resolve();
	await new Promise((r) => setImmediate(r));
	assert.equal(f.el.paused, true);
	assert.equal(f.client.snapshot().phase, "paused");
	f.grant.abort();
});

test("ordered notifications have immutable snapshots, no context or source and cancel with subscription", async () => {
	const f = setup();
	const events = [];
	const sub = new AbortController();
	for (const name of [
		"ready",
		"sourcechange",
		"play",
		"pause",
		"resume",
		"seeking",
		"seeked",
		"suspend",
		"ended",
		"stop",
	]) {
		f.client.addEventListener(name, (e) => events.push([e.type, e.detail]), { signal: sub.signal });
	}
	await playing(f);
	f.action("pause");
	f.action("play");
	await Promise.resolve();
	f.el.currentTime = 50;
	f.el.dispatchEvent(new Event("seeking"));
	f.el.dispatchEvent(new Event("seeked"));
	f.el.ended = true;
	f.el.dispatchEvent(new Event("ended"));
	await Promise.resolve();
	f.transition("suspended");
	f.client.dispatch({ type: "stop" });
	sub.abort();
	f.grant.abort();
	assert.deepEqual(
		events.map(([name]) => name),
		[
			"ready",
			"sourcechange",
			"play",
			"pause",
			"play",
			"seeking",
			"seeked",
			"ended",
			"sourcechange",
			"play",
			"suspend",
			"stop",
		],
	);
	for (const [, snapshot] of events) {
		assert.equal(Object.isFrozen(snapshot), true);
		assert.equal(
			Object.values(snapshot).every((v) => typeof v !== "object" && typeof v !== "function"),
			true,
		);
	}
});

test("Voice joins an active player and can leave and rejoin without a second native source", async () => {
	const f = setup();
	assert(f.play());
	await Promise.resolve();
	f.seek(8);
	const title = f.media.metadata;
	const voice = f.begin();
	voice.attach(f.ctx);
	f.client.dispatch({ ...f.settings, quiet: true });
	assert.equal(f.client.snapshot().gain, 0.2);
	voice.cancel();
	assert.equal(f.client.snapshot().prepared, false);
	assert.equal(f.client.snapshot().gain, 1);
	assert.equal(f.media.metadata, title);
	assert.equal(f.el.currentTime, 8);
	const again = f.begin();
	again.attach(f.ctx);
	assert.equal(f.client.snapshot().gain, 0.2);
	assert.deepEqual(f.log, ["open", "play", "attach"]);
	again.cancel();
	f.mix.release(f.ctx);
	assert.equal(f.ctx.state, "running");
	f.client.dispatch({ type: "stop" });
	assert.equal(f.ctx.state, "closed");
	assert.equal(f.handlers.size, 0);
});

for (const command of ["pause", "stop", "revoke"])
	test(`pending async URL never starts after ${command}`, async () => {
		const f = setup();
		const result = Promise.withResolvers();
		let opening;
		f.frame.open = (_, signal) => {
			opening = signal;
			return result.promise;
		};
		assert(f.play());
		if (command === "revoke") f.grant.abort();
		else f.client.dispatch({ type: command });
		assert(opening.aborted);
		result.resolve("https://example.test/late");
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(f.el.src, "");
		assert(f.el.paused);
		if (command === "pause") {
			f.frame.open = async () => "https://example.test/fresh";
			assert(f.client.dispatch({ type: "play" }));
			await new Promise((resolve) => setImmediate(resolve));
			assert.equal(f.el.src, "https://example.test/fresh");
			assert(!f.el.paused);
		}
		f.grant.abort();
	});

test("a pending foreground URL cannot start after hiding", async () => {
	const f = setup();
	const result = Promise.withResolvers();
	f.frame.open = () => result.promise;
	assert(f.play());
	f.visibility("hidden");
	result.resolve("https://example.test/late");
	await new Promise((resolve) => setImmediate(resolve));
	assert(f.el.paused);
	assert(!f.el.src);
	f.grant.abort();
});

test("Cancel retires an assigned source while native playback is pending, without losing the saved cue", async () => {
	const f = setup();
	const lease = f.begin();
	lease.attach(f.ctx);
	await Promise.resolve();
	const load = Promise.withResolvers();
	f.el.block = load.promise;
	const opens = [];
	f.frame.open = (_file, signal, _audio, failed, stage) => {
		opens.push({ signal, failed, stage });
		return `https://example.test/stream${opens.length}`;
	};
	const file = { id: "A", title: "A", size: 8192, mime: "audio/flac", read: async () => new Uint8Array(0) };
	assert(f.client.dispatch({ type: "play", selection: { current: file }, offset: 77.44 }));
	opens[0].stage("header");
	assert.equal(f.client.snapshot().reason, "header");
	assert(f.client.dispatch({ type: "pause" }));
	assert(opens[0].signal.aborted);
	assert.equal(f.el.src, "");
	assert.equal(f.client.snapshot().phase, "paused");
	assert.equal(f.client.snapshot().position, 77.44);
	f.el.block = undefined;
	assert(f.client.dispatch({ type: "play" }));
	assert.equal(opens.length, 2);
	opens[0].failed();
	opens[0].stage("submitted");
	load.resolve();
	await new Promise((r) => setImmediate(r));
	assert.equal(f.client.snapshot().phase, "playing");
	assert.equal(f.el.currentTime, 77.44);
	assert(f.client.dispatch({ type: "pause" }));
	assert(!opens[1].signal.aborted);
	assert(f.client.dispatch({ type: "play" }));
	await Promise.resolve();
	assert.equal(opens.length, 2);
	f.grant.abort();
});

test("a server format switch after Voice leaves can select a new native output", async () => {
	const f = setup();
	f.frame.queue = Object.assign(new EventTarget(), {
		inline: true,
		voice() {},
		level() {},
		playing() {},
		select() {},
	});
	f.client.dispatch({ ...f.settings, ranges: true });
	const lease = f.begin();
	lease.attach(f.ctx);
	await new Promise((r) => setImmediate(r));
	assert.equal(f.play(), true);
	await new Promise((r) => setImmediate(r));
	assert.equal(f.client.snapshot().route, "range");
	const start = () =>
		f.client.dispatch({
			type: "play",
			selection: {
				current: {
					id: "native",
					size: 1,
					title: "native",
					mime: "audio/wav",
					read() {},
					blob: () => new Blob(["x"]),
				},
			},
		});
	assert.equal(start(), false);
	assert.equal(f.client.snapshot().phase, "playing");
	lease.cancel();
	assert.equal(f.client.snapshot().route, undefined);
	assert.equal(f.client.preparedRoute(), "range");
	assert.equal(f.client.snapshot().phase, "playing");
	f.client.dispatch({ type: "stop" });
	assert.equal(f.client.preparedRoute(), undefined);
	assert.ok(start());
	await new Promise((r) => setImmediate(r));
	assert.equal(f.client.snapshot().phase, "playing");
	f.grant.abort();
});

test("native Next cannot replace playing music with a range-only track on a retained native output", async () => {
	const f = setup();
	f.frame.queue = Object.assign(new EventTarget(), {
		inline: true,
		voice() {},
		level() {},
		playing() {},
		select() {},
	});
	const current = { id: "a", title: "A", mime: "audio/wav", size: 1, blob: () => new Blob(["x"]), read() {} };
	const next = {
		id: "b",
		title: "B",
		mime: "audio/flac",
		size: 0,
		rangeOnly: true,
		resolve() {
			throw Error("must not request");
		},
		read() {},
	};
	const lease = f.begin();
	lease.attach(f.ctx);
	await new Promise((r) => setImmediate(r));
	assert.ok(f.client.dispatch({ type: "play", selection: { current, next } }));
	await new Promise((r) => setImmediate(r));
	assert.equal(f.client.snapshot().route, "blob");
	for (const step of ["voice", "retained"]) {
		if (step === "retained") lease.cancel();
		assert.equal(f.client.preparedRoute(), "blob");
		f.action("nexttrack");
		assert.equal(f.client.snapshot().id, "a");
		assert.equal(f.client.snapshot().phase, "playing");
	}
	f.grant.abort();
});

for (const beforeTurn of ["continue", "pause", "stop", "revoke", "replace"]) {
	test(`worker rollover leaves the native ended task and respects ${beforeTurn}`, async (t) => {
		const f = setup();
		t.after(() => f.grant.abort());
		f.frame.open = (_file, signal) => {
			const handle = {};
			f.el.srcObject = handle;
			signal.addEventListener("abort", () => {
				if (f.el.srcObject === handle) f.el.srcObject = null;
			});
			return handle;
		};
		await playing(f);
		const plays = () => f.log.filter((v) => v === "play").length;
		assert.equal(plays(), 1);
		f.el.ended = true;
		f.el.dispatchEvent(new Event("ended"));
		await Promise.resolve();
		assert.equal(plays(), 1);
		assert.equal(f.client.snapshot().id, "A");
		if (beforeTurn === "revoke") f.grant.abort();
		else if (beforeTurn === "replace") f.action("nexttrack");
		else if (beforeTurn !== "continue") f.action(beforeTurn);
		await new Promise((r) => setTimeout(r, 0));
		const moved = beforeTurn === "continue" || beforeTurn === "replace";
		assert.equal(plays(), moved ? 2 : 1);
		assert.equal(f.el.muted, false);
		if (moved) assert.equal(f.client.snapshot().id, "B");
	});
}

for (const outcome of ["ready", "denied", "hidden", "revoked", "stale", "interrupted", "cancel"])
	test(`cold explicit play after transient activation expires: ${outcome}`, async (t) => {
		const f = setup();
		t.after(() => f.grant.abort());
		const item = { id: "A", title: "A", size: 8192, mime: "audio/flac", read: async () => new Uint8Array(0) };
		const play = { type: "play", selection: { current: item }, offset: 36 };
		navigator.userActivation.isActive = false;
		assert(!f.begin());
		assert(!f.client.dispatch(play));
		assert.deepEqual(f.log, []);
		const opening = Promise.withResolvers();
		if (outcome === "hidden") f.visibility("hidden");
		if (outcome === "revoked") f.grant.abort();
		if (outcome === "stale") item.available = () => false;
		if (outcome === "interrupted") f.transition("interrupted", f.session);
		if (outcome === "cancel") f.frame.open = () => opening.promise;
		if (outcome === "denied")
			f.el.play = async () => {
				f.log.push("play");
				throw new Error("Native play blocked");
			};
		const accepted = f.client.dispatch({ ...play, explicitRequest: true });
		assert.equal(accepted, ["ready", "denied", "cancel"].includes(outcome));
		if (outcome === "cancel") {
			f.client.dispatch({ type: "stop" });
			opening.resolve("https://example.test/late");
		}
		await new Promise((resolve) => setImmediate(resolve));
		f.visibility("visible");
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(f.log.filter((step) => step === "play").length, Number(["ready", "denied"].includes(outcome)));
		assert.equal(f.client.snapshot().phase === "playing", outcome === "ready");
		if (outcome === "ready") assert.equal(f.el.currentTime, 36);
		if (outcome === "denied") assert.equal(f.client.snapshot().phase, "error");
	});
