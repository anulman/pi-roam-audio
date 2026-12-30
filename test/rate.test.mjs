import assert from "node:assert/strict";
import test from "node:test";
import { estimate, refillDelay } from "../rate.ts";
import { setup } from "./driver-fixture.mjs";

for (const rate of [0.5, 1, 1.5, 2]) {
	test(`worker clocks predict and wake at ${rate}x without exceeding submitted lead`, () => {
		assert.equal(estimate(3, 4, 0.25, rate), 3 + 0.25 * rate);
		assert.equal(estimate(3, 4, 10, rate), Math.min(4, 3 + 0.65 * rate));
		assert.equal(refillDelay(3, 3.125, 3.25, rate), 125 / rate);
		assert.equal(refillDelay(3, 3, 3 + 0.7 * rate, rate), undefined);
	});
	test(`driver keeps ${rate}x across freeze, thaw, seek, resume and rollover`, async (t) => {
		const f = setup();
		t.after(() => f.grant.abort());
		navigator.mediaSession = f.media;
		const { client, el } = f;
		const current = {
			id: "a",
			title: "a",
			mime: "audio/flac",
			size: 42,
			available: () => true,
			read: async () => new Uint8Array(42),
		};
		assert.equal(client.snapshot().rate, 1);
		assert(client.dispatch({ type: "rate", rate }));
		assert(client.dispatch({ type: "play", selection: { current, next: { ...current, id: "b" } } }));
		await Promise.resolve();
		f.seek(34);
		assert.equal(el.playbackRate, rate);
		assert.equal(f.media.position.playbackRate, rate);
		assert(f.quarantine(true));
		assert.equal(el.playbackRate, 0);
		assert.equal(client.snapshot().phase, "buffering");
		assert.equal(client.snapshot().rate, rate);
		assert.equal(f.media.position, undefined);
		assert(f.quarantine(false));
		assert.equal(client.snapshot().phase, "buffering");
		client.continueAfterGap("a");
		assert.equal(el.playbackRate, rate);
		assert.equal(client.snapshot().phase, "playing");
		assert.equal(f.log.filter((e) => e === "play").length, 1);
		assert(client.dispatch({ type: "seek", position: 18 }));
		assert.equal(el.playbackRate, rate);
		f.action("pause");
		assert.equal(client.snapshot().phase, "paused");
		assert(client.dispatch({ type: "play" }));
		await Promise.resolve();
		assert.equal(el.playbackRate, rate);
		el.ended = true;
		el.dispatchEvent(new Event("ended"));
		await Promise.resolve();
		assert.equal(client.snapshot().id, "b");
		assert.equal(el.playbackRate, rate);
		assert(f.quarantine(true));
		assert(client.dispatch({ type: "rate", rate: 1.25 }));
		assert.equal(el.playbackRate, 0);
		assert.equal(client.snapshot().phase, "buffering");
		f.quarantine(false);
		client.continueAfterGap("b");
		assert.equal(el.playbackRate, 1.25);
		assert.equal(client.snapshot().rate, 1.25);
	});
}
test("zero is only a hold; invalid speed cannot change intent or start a clock", (t) => {
	const f = setup();
	t.after(() => f.grant.abort());
	for (const rate of [0, -1, NaN, Infinity, 0.49, 2.01, "1"]) {
		assert.equal(f.client.dispatch({ type: "rate", rate }), false);
		assert.equal(f.client.snapshot().rate, 1);
		assert.equal(estimate(12, 16, 0.2, rate), 12);
		assert.equal(refillDelay(12, 12, 12.3, rate), undefined);
	}
	assert(!f.log.includes("play"));
});
test("a rejected rate restoration leaves the player paused with no new Play", async (t) => {
	const f = setup();
	t.after(() => f.grant.abort());
	navigator.mediaSession = f.media;
	const current = {
		id: "a",
		title: "a",
		mime: "audio/flac",
		size: 42,
		available: () => true,
		read: async () => new Uint8Array(42),
	};
	assert(f.client.dispatch({ type: "play", selection: { current } }));
	await Promise.resolve();
	f.seek(24);
	assert(f.quarantine(true));
	assert(f.quarantine(false));
	Object.defineProperty(f.el, "playbackRate", {
		get: () => 0,
		set() {
			throw Error("unsupported");
		},
	});
	f.client.continueAfterGap("a");
	assert.equal(f.client.snapshot().phase, "paused");
	assert(f.el.paused);
	assert.equal(f.log.filter((x) => x === "play").length, 1);
});
