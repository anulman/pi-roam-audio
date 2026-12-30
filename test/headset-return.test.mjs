import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

for (const mode of ["locked", "delayed", "repeated", "joining", "offline", "ended", "held"]) {
	test(`headset mute across visibility requires composer confirmation: ${mode}`, async (t) => {
		const f = await muted("voice", false, false);
		t.after(f.close);
		delete f.session.state;
		const toggle = (isActivating) => {
			f.action("togglemicrophone", { isActivating });
			f.tap.muted = !isActivating;
			f.tap.dispatchEvent(new Event(isActivating ? "unmute" : "mute"));
		};
		if (mode === "joining") f.visibility("visible");
		toggle(false);
		assert.equal(f.session.type, "play-and-record");
		if (mode === "joining") {
			toggle(true);
			assert(!f.duplex.inputRequested);
			f.visibility("hidden");
			f.stale({});
		}
		if (mode === "offline") f.room.online = false;
		if (mode === "delayed") f.visibility("visible");
		toggle(true);
		if (mode === "offline") {
			f.duplex.dispatch({ type: "disconnect", forbidden: false });
			f.room.online = true;
			f.duplex.dispatch({ type: "return" });
		}
		if (mode === "held") {
			const scope = new AbortController();
			const hold = f.duplex.quarantine(scope.signal, () => assert.fail());
			assert(hold?.check());
			scope.abort();
			hold.release();
		}
		if (mode === "ended") {
			f.tap.stop();
			f.tap.dispatchEvent(new Event("ended"));
		}
		f.visibility("visible");
		if (mode === "repeated") toggle(false);
		toggle(true);
		f.stale({});
		assert(f.duplex.muted && !f.duplex.inputRequested);
		assert(!f.events.includes("input"));
		f.duplex.dispatch({ type: "mute", muted: false });
		if (mode === "ended") {
			assert(!f.duplex.inputRequested);
			return;
		}
		assert(f.duplex.inputRequested && f.duplex.muted);
		f.processors
			.at(-1)
			.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([0.5]), sampleRate: 48000 } });
		assert(!f.duplex.muted);
		assert.deepEqual(
			f.events.filter((e) => e === "capture" || e === "input"),
			["capture", "input"],
		);
	});
}
