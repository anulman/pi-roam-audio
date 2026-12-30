import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

for (const cause of ["ended", "session"])
	test(`pending input distinguishes ${cause} from withheld callbacks`, async (t) => {
		const f = await muted("voice");
		t.after(f.close);
		f.duplex.dispatch({ type: "mute", muted: false });
		const callback = f.processors.at(-1).onaudioprocess;
		assert.equal(f.codes.at(-1), "voice.admit.joining");
		if (cause === "ended") {
			f.tap.stop();
			f.tap.dispatchEvent(new Event("ended"));
		} else {
			f.session.type = "ambient";
			f.session.dispatchEvent(new Event("statechange"));
		}
		assert.equal(f.codes.includes("voice.track.ended"), cause === "ended");
		assert.deepEqual(f.codes.slice(-4), [
			`voice.release.${cause}`,
			"voice.release-policy",
			"voice.cancel.policy",
			"voice.cancel-return",
		]);
		callback({});
		callback({});
		assert.deepEqual(
			f.codes.filter((c) => c.startsWith("voice.processor.")),
			["voice.processor.stale"],
		);
		assert(!f.events.includes("input"));
	});

test("visible headset activation requires confirmation and only the first callback is traced", async (t) => {
	const f = await muted("voice", false, false);
	f.visibility("visible");
	f.action("togglemicrophone", { isActivating: false });
	t.after(f.close);
	f.tap.muted = true;
	f.action("togglemicrophone", { isActivating: true });
	assert.deepEqual(f.codes.slice(-3), ["voice.toggle.activate", "voice.activate", "voice.activate.ineligible"]);
	f.tap.muted = false;
	f.tap.dispatchEvent(new Event("unmute"));
	assert(!f.duplex.inputRequested);
	f.duplex.dispatch({ type: "mute", muted: false });
	const callback = f.processors.at(-1).onaudioprocess;
	const inputBuffer = { getChannelData: () => new Float32Array(4), sampleRate: 48000 };
	for (let i = 0; i < 64; i++) callback({ inputBuffer });
	assert.deepEqual(f.codes.slice(-4), ["voice.admit.joining", "voice.processor.first", "voice.commit", "voice.admit"]);
	assert.equal(f.events.filter((e) => e === "input").length, 64);
});

test("a held microphone logs toggle direction without acting on it", async (t) => {
	const f = await muted("voice", true);
	const signal = new AbortController();
	t.after(() => signal.abort());
	t.after(f.close);
	assert.ok(f.duplex.quarantine(signal.signal, () => assert.fail()));
	const n = f.codes.length;
	f.action("togglemicrophone", { isActivating: true });
	f.action("togglemicrophone", { isActivating: false });
	assert.deepEqual(f.codes.slice(n), ["voice.toggle.activate", "voice.toggle.mute"]);
	assert(!f.duplex.inputRequested);
});
