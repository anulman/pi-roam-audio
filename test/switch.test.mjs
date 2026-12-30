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
