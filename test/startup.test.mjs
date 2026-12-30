import assert from "node:assert/strict";
import test from "node:test";
import { bindDiagnosticSink } from "../diagnostics.ts";
import { setup } from "./driver-fixture.mjs";

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function hidden(t) {
	const f = setup();
	const voice = f.begin();
	voice.attach(f.ctx);
	await settle();
	f.visibility("hidden");
	t.after(() => f.grant.abort());
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
	return { f, voice };
}

test("a timed out hidden start releases its stream and ignores late success", async (t) => {
	const { f } = await hidden(t);
	const events = [];
	bindDiagnosticSink((code) => events.push(code), f.grant.signal);
	const pending = Promise.withResolvers();
	f.el.block = pending.promise;
	assert(f.play());
	t.mock.timers.tick(9999);
	assert.equal(f.client.snapshot().phase, "loading");
	t.mock.timers.tick(1);
	pending.resolve();
	await settle();
	assert.equal(f.client.snapshot().phase, "paused");
	assert(events.includes("audio.request-start.timeout"));
	assert(events.includes("audio.stream.release"));
});

for (const reason of ["expiry", "clock rollback", "voice detached", "media paused", "unchanged"]) {
	test(`revalidate a hidden start when the provider returns: ${reason}`, async (t) => {
		const { f, voice } = await hidden(t);
		const url = Promise.withResolvers();
		f.frame.open = () => url.promise;
		assert(f.play());
		assert(!f.log.includes("play"));
		if (reason === "expiry") t.mock.timers.setTime(11001);
		if (reason === "clock rollback") t.mock.timers.setTime(800);
		if (reason === "voice detached") voice.cancel();
		if (reason === "media paused") navigator.mediaSession.playbackState = "paused";
		url.resolve("https://example.test/stream");
		await settle();
		assert.equal(f.log.filter((event) => event === "play").length, Number(reason === "unchanged"));
	});
}
