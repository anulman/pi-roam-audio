import assert from "node:assert/strict";
import test from "node:test";
import { acceptsFlac } from "../mse-flac.ts";
import { setup } from "./driver-fixture.mjs";

function view(key, rate) {
	return {
		key,
		rate,
		duration: 10000,
		manage: true,
		barrier: crypto.randomUUID(),
		guard: "member",
		lease: crypto.randomUUID(),
		epoch: 1,
		revision: 1,
		seq: 0,
		local: "paused",
		pos: 0,
		at: 0,
		playing: 0,
		joined: 0,
	};
}
const admitted = (v) => ({ ...v, seq: 1, local: "buffering", joined: 1 });
function play(client, listener, id) {
	return client.dispatch({
		type: "play",
		selection: {
			current: {
				id,
				title: id,
				mime: "audio/flac",
				size: 42,
				available: () => listener.active,
				read: async () => new Uint8Array(42),
			},
		},
	});
}
async function staged(t) {
	const f = setup(),
		{ client } = f;
	t.after(() => f.grant.abort());
	navigator.mediaSession = f.media;
	assert.equal(client.acceptsFlac, acceptsFlac);
	assert(client.dispatch({ type: "rate", rate: 1.25 }));
	const a = view("a", 1.5),
		b = view("b", 2);
	const prior = client.listen(a),
		source = { start: () => play(client, prior, "a"), leave: () => assert.fail("unexpected prior leave") };
	assert.equal(prior.advance(a, 0, source).op, "join");
	prior.advance(admitted(a), 0, source);
	await Promise.resolve();
	f.seek(0);
	assert.equal(prior.advance(admitted(a), 0, source).op, "ready");
	const target = client.listen(b, prior);
	assert(target);
	assert(!client.listen(b, prior));
	assert(!client.listen(a, target));
	assert(prior.active && !target.active && !target.resumable);
	const dispatch = {
		start() {
			assert(!prior.active && target.active);
			assert.equal(client.snapshot().rate, 1.5);
			return play(client, target, "b");
		},
		leave: () => {},
	};
	const report = target.advance(b, 0, dispatch);
	assert.equal(report.op, "join");
	assert(!target.advance(b, 0, dispatch));
	assert.equal(client.snapshot().id, "a");
	assert.equal(client.snapshot().phase, "playing");
	assert.equal(client.snapshot().rate, 1.5);
	assert.deepEqual(
		f.log.filter((x) => x === "play"),
		["play"],
	);
	return { ...f, prior, target, report, dispatch, b: admitted(b) };
}
for (const condition of [
	"cancel",
	"denied",
	"pause",
	"pause-play",
	"hidden",
	"device",
	"gap",
	"native-pause",
	"barrier",
	"guard",
	"lease",
	"seq",
	"revision",
	"epoch",
	"key",
	"local",
	"prior-release",
])
	test(`candidate cannot take output after ${condition}`, async (t) => {
		const { client, action, session, el, visibility, log, prior, target, b, dispatch, report } = await staged(t);
		switch (condition) {
			case "cancel":
				target.release();
				break;
			case "denied":
				assert(target.rejected(report));
				break;
			case "pause":
				action("pause");
				break;
			case "pause-play":
				action("pause");
				assert(client.dispatch({ type: "play" }));
				await Promise.resolve();
				break;
			case "hidden":
				visibility("hidden");
				break;
			case "device":
				session.state = "interrupted";
				break;
			case "gap":
				prior.interrupt();
				break;
			case "native-pause":
				el.paused = true;
				break;
			case "prior-release":
				prior.release();
				break;
			case "seq":
			case "revision":
			case "epoch":
				b[condition]++;
				break;
			case "local":
				b.local = "playing";
				break;
			default:
				b[condition] = crypto.randomUUID();
		}
		const count = log.length;
		target.advance(b, 1, dispatch);
		target.release();
		target.advance(b, 2, dispatch);
		assert.equal(client.snapshot().id, "a");
		assert(!target.active);
		assert.equal(log.length, count);
		assert(!target.rejected(report));
		if (condition !== "prior-release") assert.equal(client.snapshot().rate, 1.5);
	});
test("single acknowledged candidate takes over without an idle event and restores personal speed on leave", async (t) => {
	const { client, log, prior, target, dispatch, b } = await staged(t);
	const phases = [];
	client.addEventListener("change", () => phases.push(client.snapshot().phase));
	target.advance(b, 1, dispatch);
	await Promise.resolve();
	assert.equal(target.advance(b, 2, dispatch).op, "ready");
	prior.release();
	assert.equal(client.snapshot().id, "b");
	assert.equal(client.snapshot().rate, 2);
	assert.equal(client.snapshot().phase, "playing");
	assert(!phases.includes("idle"));
	assert.equal(log.filter((x) => x === "play").length, 2);
	target.release();
	assert.equal(client.snapshot().rate, 1.25);
});
test("a failed native start never replays the previous track", async (t) => {
	const { client, el, log, prior, target, dispatch, b } = await staged(t);
	el.block = Promise.reject(new DOMException("permission denied", "NotAllowedError"));
	target.advance(b, 1, dispatch);
	await new Promise((r) => setImmediate(r));
	target.advance(b, 2, dispatch);
	assert(!prior.active && !target.active);
	assert.equal(client.snapshot().id, "b");
	assert.equal(client.snapshot().phase, "error");
	assert.equal(log.filter((x) => x === "play").length, 2);
});

for (const action of ["pause", "stop", "revoke", "replace", "success", "other"])
	test(`owned controls during a pending native switch: ${action}`, async (t) => {
		const f = await staged(t);
		const { client, el, handlers, media, target, dispatch, b, log } = f;
		const old = handlers.get("stop");
		assert(old);
		const pending = Promise.withResolvers();
		el.block = pending.promise;
		target.advance(b, 1, dispatch);
		const stop = handlers.get("stop");
		assert(stop && stop !== old);
		assert(handlers.has("pause"));
		assert.equal(media.metadata.title, "b");
		assert.equal(client.snapshot().phase, "loading");
		old({});
		f.action("play");
		assert.equal(client.snapshot().phase, "loading");
		const other = { title: "external" };
		switch (action) {
			case "pause":
			case "stop":
				f.action(action);
				break;
			case "revoke":
				f.grant.abort();
				break;
			case "replace":
				el.block = undefined;
				assert(play(client, target, "c"));
				break;
			case "other":
				media.metadata = other;
				stop({});
				break;
		}
		pending.resolve();
		await new Promise((r) => setImmediate(r));
		const after = client.snapshot();
		if (action === "pause") assert.equal(after.phase, "paused");
		else if (action === "stop" || action === "revoke") assert.equal(after.phase, "idle");
		else {
			assert.equal(after.phase, "playing");
			assert.equal(after.id, action === "replace" ? "c" : "b");
		}
		if (action === "other") assert.equal(media.metadata, other);
		if (action !== "success" && action !== "pause") {
			stop({});
			assert.deepEqual(client.snapshot(), after);
		}
		assert.equal(log.filter((x) => x === "play").length, action === "replace" ? 3 : 2);
	});
test("an unrelated media owner is never replaced during a native switch", async (t) => {
	const { client, el, media, target, dispatch, b } = await staged(t);
	const pending = Promise.withResolvers();
	el.block = pending.promise;
	const other = { title: "external" };
	media.metadata = other;
	target.advance(b, 1, dispatch);
	assert.equal(client.snapshot().phase, "loading");
	assert.equal(media.metadata, other);
	pending.resolve();
	await new Promise((r) => setImmediate(r));
	assert.equal(media.metadata, other);
});
for (const action of ["pause", "stop", "revoke"])
	test(`delivered ${action} cancels a switch before the input opens`, async (t) => {
		const f = await staged(t);
		const pending = Promise.withResolvers();
		f.frame.open = () => pending.promise;
		f.target.advance(f.b, 1, f.dispatch);
		assert.equal(f.client.snapshot().phase, "loading");
		if (action === "revoke") f.grant.abort();
		else f.action(action);
		pending.resolve("https://example.test/b");
		await new Promise((r) => setImmediate(r));
		assert.equal(f.client.snapshot().phase, action === "pause" ? "paused" : "idle");
		assert.equal(f.log.filter((x) => x === "play").length, 1);
	});
