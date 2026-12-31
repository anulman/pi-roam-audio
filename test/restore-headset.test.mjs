import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

for (const mode of ["voice", "idle", "playing"]) {
	test(`new Voice respects a fresh headset mute before the first sample in ${mode}`, async (t) => {
		const prior = await muted(mode, true);
		const stale = prior.handlers.get("togglemicrophone");
		prior.close();
		const f = await muted(mode, false, false);
		t.after(f.close);
		assert(!f.duplex.muted && f.duplex.inputRequested);
		f.action("togglemicrophone", { isActivating: false });
		stale({ isActivating: true });
		f.stale({ inputBuffer: { getChannelData: () => assert.fail("stale microphone read") } });
		assert(!f.duplex.inputRequested);
		assert(f.duplex.muted);
		assert(!f.events.includes("input"));
		f.action("togglemicrophone", { isActivating: true });
		assert(f.duplex.inputRequested, f.codes.join(" "));
		assert(f.duplex.muted);
		const callback = f.processors.at(-1).onaudioprocess;
		const inputBuffer = { getChannelData: () => new Float32Array(4), sampleRate: 48000 };
		callback({ inputBuffer });
		assert(!f.duplex.muted);
		assert.equal(f.events.filter((e) => e === "input").length, 1);
		assert.equal(f.events.filter((e) => e === "capture").length, 1);
		f.duplex.dispatch({ type: "mute", muted: true });
		f.action("togglemicrophone", { isActivating: true });
		callback({ inputBuffer });
		assert(f.duplex.muted);
		assert(!f.duplex.inputRequested);
		assert.equal(f.events.filter((e) => e === "input").length, 1);
	});
}
