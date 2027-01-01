import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

for (const cause of ["detach", "room", "deny", "ended", "native", "session", "hold", "pagehide"]) {
	test(`a background Voice interval ends once on ${cause}`, async (t) => {
		const f = await muted("voice", false, false);
		t.after(f.close);
		assert(f.el.loop && !f.el.paused);
		assert.equal(f.client.snapshot().phase, "idle");
		assert.equal(f.media.metadata, null);
		assert.deepEqual(Array.from(f.handlers.keys()), ["togglemicrophone"]);
		const count = f.log.length;
		switch (cause) {
			case "detach":
				f.voice.abort();
				break;
			case "room":
				f.duplex.dispatch({ type: "disconnect", forbidden: false });
				break;
			case "deny":
				f.duplex.dispatch({ type: "deny" });
				break;
			case "ended":
				f.tap.stop();
				f.tap.dispatchEvent(new Event("ended"));
				break;
			case "native":
				f.paused();
				break;
			case "session":
				f.transition("interrupted", f.session);
				break;
			case "hold":
				f.duplex.dispatch({ type: "mute", muted: true });
				assert(f.quarantine(true));
				break;
			case "pagehide":
				window.dispatchEvent(new Event("pagehide"));
				break;
		}
		await Promise.resolve();
		assert(!f.el.loop && f.el.paused && !f.el.src);
		f.release();
		f.visibility("hidden");
		assert(!f.el.loop && f.el.paused && !f.el.src);
		assert(!f.log.slice(count).includes("gesture"));
	});
}

test("hidden Play takes the primed element from Voice and returns it when music pauses", async (t) => {
	const f = await muted("voice", false, false);
	t.after(f.close);
	f.el.ownerDocument.defaultView = Object.assign(window, f.el.ownerDocument.defaultView);
	assert(f.el.loop && !f.el.paused);
	assert(f.play());
	await Promise.resolve();
	assert.equal(f.client.snapshot().phase, "playing");
	assert(!f.el.loop && !f.el.paused);
	f.action("pause");
	f.visibility("visible");
	f.visibility("hidden");
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(f.client.snapshot().phase, "paused");
	assert(f.el.loop && !f.el.paused);
});

test("a stale rejection cannot clear a replacement source", async (t) => {
	const f = await muted("voice", false, false, { waiting: true, visible: true });
	t.after(f.close);
	f.el.ownerDocument.defaultView = Object.assign(window, f.el.ownerDocument.defaultView);
	Object.assign(f.room, { owner: true, awaiting: false });
	const trial = Promise.withResolvers();
	f.el.block = trial.promise;
	f.visibility("hidden");
	assert(f.el.loop);
	f.el.block = undefined;
	f.visibility("visible");
	assert(f.play());
	trial.reject(Error());
	await Promise.resolve();
	await Promise.resolve();
	assert(!f.el.paused && !f.el.loop);
	assert.equal(f.client.snapshot().phase, "playing");
});
for (const event of ["pause", "stop", "denial", "inactive", "native", "return"]) {
	test(`only native loss or denial suppresses the next idle Voice interval: ${event}`, async (t) => {
		const f = await muted("voice", false, false, { waiting: true, visible: true });
		t.after(f.close);
		Object.assign(f.room, { owner: true, awaiting: false });
		const play = f.el.play.bind(f.el);
		f.el.play = () => {
			const result = play();
			if (event === "pause" || event === "stop") f.client.dispatch({ type: event });
			if (event === "denial") return Promise.reject(Error());
			return result;
		};
		f.visibility("hidden");
		await Promise.resolve();
		if (event === "inactive") f.transition("inactive", f.session);
		if (event === "native") f.paused();
		f.visibility("visible");
		assert.equal(!!f.el.loop, ["return", "pause", "stop"].includes(event));
		f.el.play = play;
		f.release();
		f.visibility("hidden");
		assert.equal(!f.el.paused, ["return", "pause", "stop"].includes(event));
	});
}
