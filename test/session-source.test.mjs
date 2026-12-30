import assert from "node:assert/strict";
import test from "node:test";
import { bindDiagnosticSink } from "../diagnostics.ts";
import { muted } from "./interruption-fixture.mjs";

test("state changes report their event source without interpreting an absent session state", async (t) => {
	const f = await muted("voice", false, false);
	t.after(f.close);
	const scope = new AbortController();
	t.after(() => scope.abort());
	const events = [];
	assert(bindDiagnosticSink((code) => events.push(code), scope.signal));
	delete f.session.state;
	f.action("togglemicrophone", { isActivating: false });
	f.tap.muted = true;
	f.tap.dispatchEvent(new Event("mute"));
	f.session.dispatchEvent(new Event("statechange"));
	f.ctx.dispatchEvent(new Event("statechange"));
	f.transition("active", f.session);
	scope.abort();
	f.session.dispatchEvent(new Event("statechange"));
	assert.deepEqual(
		events.filter((c) => /audio\.(session|context)\./.test(c)),
		[
			"audio.session.unknown",
			"audio.session.duplex",
			"audio.context.change",
			"audio.session.active",
			"audio.session.duplex",
		],
	);
	assert(f.codes.includes("voice.headset.retained"));
	f.action("togglemicrophone", { isActivating: true });
	f.tap.muted = false;
	f.tap.dispatchEvent(new Event("unmute"));
	assert.deepEqual(f.codes.slice(-3), ["voice.track.unmute", "voice.track-ready", "voice.admit.joining"]);
	assert(f.duplex.inputRequested && f.duplex.muted);
	assert(!f.events.includes("input"));
});
