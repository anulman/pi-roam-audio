import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

for (const mode of ["voice", "playing", "paused"])
	for (const hardware of [false, true])
		test(`external video relinquishes focus, hidden muted ${mode}, headset=${hardware}`, async (t) => {
			const f = await muted(mode, hardware);
			t.after(f.close);
			const lease = f.system.attached();
			assert(lease);
			const policy = f.session.type;
			const before = f.log.slice();
			f.interrupt();
			assert.equal(f.client.snapshot().prepared, false);
			f.stale({});
			f.release();
			assert(f.system.attached() === lease && !lease.aborted);
			assert.equal(f.session.type, policy);
			assert.equal(f.client.snapshot().prepared, true);
			if (mode === "playing") f.native();
			assert.equal(f.client.snapshot().phase, mode === "voice" ? "idle" : mode);
			assert.equal(f.el.currentTime, mode === "voice" ? 0 : 34);
			assert.equal(f.el.paused, mode !== "playing");
			assert.deepEqual(f.log, before);
			f.stale({});
			assert(f.duplex.muted && !f.duplex.inputRequested);
			assert.deepEqual(
				f.events.filter((x) => x === "input" || x === "capture"),
				["capture"],
			);
			assert.equal(f.processors.length, 2);
			assert.equal(document.visibilityState, "hidden");
		});
for (const event of [
	"pause",
	"stop",
	"seek",
	"previous",
	"next",
	"room",
	"track",
	"voice",
	"share",
	"lock",
	"revoke",
	"closed",
	"pagehide",
	"metadata",
	"inactive",
	"takeover",
	"only-running",
	"suspension",
	"early-pause",
	"hardware",
])
	test(`no resurrection: ${event}`, async (t) => {
		const f = await muted("playing", event === "hardware");
		t.after(f.close);
		if (event === "early-pause") f.paused();
		if (event === "suspension") f.transition("suspended");
		else f.interrupt();
		switch (event) {
			case "pause":
			case "stop":
				f.action(event);
				break;
			case "seek":
				f.action("seekto", { seekTime: 90 });
				break;
			case "previous":
			case "next":
				f.action(`${event}track`);
				break;
			case "room":
				f.room.online = false;
				f.duplex.dispatch({ type: "disconnect", forbidden: true });
				f.room.online = true;
				break;
			case "track":
				f.tap.stop();
				f.tap.dispatchEvent(new Event("ended"));
				break;
			case "voice":
				f.voice.abort();
				break;
			case "share":
				f.client.dispatch({ ...f.settings, shared: false });
				break;
			case "lock":
				f.client.dispatch({ ...f.settings, lock: false });
				break;
			case "revoke":
				f.grant.abort();
				break;
			case "closed":
				f.transition("closed");
				break;
			case "pagehide":
				window.dispatchEvent(new Event("pagehide"));
				break;
			case "metadata":
				f.media.metadata = { title: "video" };
				break;
			case "inactive":
				f.transition("inactive", f.session);
				break;
			case "takeover":
				f.session.type = "ambient";
				break;
			case "hardware":
				f.action("togglemicrophone", { isActivating: true });
				f.action("pause");
				break;
		}
		f.visibility("visible");
		f.release();
		if (event !== "only-running" && f.el.src) f.native();
		f.stale({});
		assert(f.el.paused);
		assert.notEqual(f.client.snapshot().phase, "playing");
		assert.equal(f.log.filter((x) => x === "play").length, 1);
		assert.deepEqual(
			f.events.filter((x) => x === "input" || x === "capture"),
			["capture"],
		);
		assert.equal(f.processors.length, 2);
	});
for (const hardware of [false, true])
	test(`physical track silenced during OS interruption never opens input, headset=${hardware}`, async (t) => {
		const f = await muted("playing", hardware);
		t.after(f.close);
		f.interrupt();
		f.tap.muted = true;
		f.tap.dispatchEvent(new Event("mute"));
		navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
		f.tap.muted = false;
		f.tap.dispatchEvent(new Event("unmute"));
		f.release();
		f.native();
		f.stale({});
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.processors.length, 2);
		assert(f.duplex.muted && !f.duplex.inputRequested);
		assert.deepEqual(
			f.events.filter((x) => x === "input" || x === "capture"),
			["capture"],
		);
	});
for (const event of ["session-only", "clock-first", "paused-no-track-play", "no-resume", "explicit-stop"])
	test(`handoff order ${event}`, async (t) => {
		const f = await muted(event === "paused-no-track-play" ? "paused" : "playing");
		t.after(f.close);
		if (event === "clock-first") f.transition("interrupted");
		f.transition("interrupted", f.session);
		if (event === "explicit-stop") f.action("stop");
		if (event === "no-resume") f.paused();
		if (event === "clock-first") f.transition("running");
		f.transition("active", f.session);
		if (event === "paused-no-track-play") f.native();
		assert.equal(f.el.paused, !["session-only", "clock-first"].includes(event));
		assert.equal(f.log.filter((x) => x === "play").length, 1);
		assert(f.duplex.muted);
	});
for (const loss of ["disconnect", "ended", "replacement", "denied"])
	test(`Voice cannot inherit a lost muted lease: ${loss}`, async (t) => {
		const f = await muted("voice");
		t.after(f.close);
		f.interrupt();
		if (loss === "disconnect") f.duplex.dispatch({ type: "disconnect", forbidden: false });
		if (loss === "ended") f.tap.stop();
		if (loss === "replacement")
			navigator.audioSession = Object.assign(new EventTarget(), { type: "play-and-record", state: "active" });
		if (loss === "denied") f.duplex.dispatch({ type: "deny" });
		f.release();
		assert(!f.system.attached());
		assert(!f.client.snapshot().prepared);
		assert(f.duplex.muted);
	});
for (const hardware of [false, true])
	test(`only explicit ${hardware ? "headset" : "composer"} activation reopens the input processor after focus returns`, async (t) => {
		const f = await muted("voice", hardware);
		t.after(f.close);
		f.interrupt();
		f.release();
		const sample = { inputBuffer: { getChannelData: () => new Float32Array([0]), sampleRate: 48000 } };
		f.stale(sample);
		assert(f.duplex.muted);
		if (hardware) f.action("togglemicrophone", { isActivating: true });
		else f.duplex.dispatch({ type: "mute", muted: false });
		assert.equal(f.processors.length, 3);
		f.stale(sample);
		assert(f.duplex.muted);
		f.processors.at(-1).onaudioprocess(sample);
		assert(!f.duplex.muted);
		assert.deepEqual(
			f.events.filter((x) => x === "input" || x === "capture"),
			["capture", "input"],
		);
	});

for (const mode of ["voice", "playing"])
	test(`native track mute during explicit interruption preserves ${mode} duplex ownership`, async (t) => {
		const f = await muted(mode, false, false);
		t.after(f.close);
		f.interrupt();
		f.tap.muted = true;
		f.tap.dispatchEvent(new Event("mute"));
		assert.equal(f.session.type, "play-and-record");
		f.stale({});
		f.tap.muted = false;
		f.tap.dispatchEvent(new Event("unmute"));
		f.stale({});
		f.release();
		assert.equal(f.session.type, "play-and-record");
		assert.equal(f.events.filter((e) => e === "capture").length, 1);
		assert(!f.events.includes("input"));
		f.voice.abort();
		assert.equal(f.session.type, "auto");
	});
for (const edge of [
	"offline",
	"forbidden",
	"ended",
	"not-interrupted",
	"guest",
	"awaiting",
	"disabled",
	"mute-offline",
])
	test(`unmuted interruption policy releases on ${edge}`, async (t) => {
		const f = await muted("playing", false, false);
		t.after(f.close);
		if (edge !== "not-interrupted") f.interrupt();
		else f.visibility("visible");
		if (edge === "offline" || edge === "mute-offline") f.room.online = false;
		if (edge === "guest") f.room.owner = false;
		if (edge === "awaiting") f.room.awaiting = true;
		if (edge === "disabled") f.tap.enabled = false;
		f.tap.muted = true;
		f.tap.dispatchEvent(new Event("mute"));
		if (edge === "forbidden") f.duplex.dispatch({ type: "disconnect", forbidden: true });
		if (edge === "ended") {
			f.tap.stop();
			f.tap.dispatchEvent(new Event("ended"));
		}
		if (edge === "mute-offline") f.duplex.dispatch({ type: "mute", muted: true });
		assert.equal(f.session.type, "auto");
	});
for (const hardware of [true, false])
	for (const edge of ["native", "denied", "pause", "stop", "offline", "revoked", "clock-denied", "premature"])
		test(`active session precedes clock, headset=${hardware}, ${edge}`, async (t) => {
			const f = await muted("playing", hardware);
			t.after(f.close);
			f.transition("interrupted", f.session);
			f.paused();
			f.transition("suspended");
			f.transition("active", f.session);
			assert(f.el.paused);
			if (edge === "pause" || edge === "stop") f.action(edge);
			if (edge === "offline") f.duplex.dispatch({ type: "disconnect", forbidden: false });
			if (edge === "revoked") f.grant.abort();
			if (edge === "clock-denied") f.transition("suspended");
			if (edge === "premature") f.native();
			f.transition("running");
			assert(f.el.paused);
			if (edge !== "denied" && f.el.src) f.native();
			assert.equal(f.el.paused, edge !== "native");
			assert.equal(f.client.snapshot().phase === "playing", edge === "native");
			assert.equal(f.log.filter((x) => x === "play").length, 1);
			f.stale({});
			assert(f.duplex.muted && !f.duplex.inputRequested);
			assert.equal(f.processors.length, 2);
			assert(!f.events.includes("input"));
		});

for (const edge of [
	"track-first",
	"session-first",
	"clock-first",
	"paused",
	"mute",
	"headset",
	"pause",
	"stop",
	"deny",
	"offline",
	"disabled",
	"ended",
	"inactive",
	"revoked",
	"policy",
	"withheld",
]) {
	test(`live session handback: ${edge}`, async (t) => {
		const f = await muted(edge === "paused" ? "paused" : "playing", false, false);
		t.after(f.close);
		const sample = { inputBuffer: { getChannelData: () => new Float32Array([1]), sampleRate: 48000 } };
		f.stale(sample);
		const silence = () => {
			f.tap.muted = true;
			f.tap.dispatchEvent(new Event("mute"));
		};
		if (edge === "track-first") silence();
		if (edge === "clock-first") f.transition("interrupted");
		f.transition("interrupted", f.session);
		f.paused();
		f.stale({});
		if (edge !== "track-first") silence();
		f.transition("suspended");
		if (edge === "mute") f.duplex.dispatch({ type: "mute", muted: true });
		if (edge === "headset") f.action("togglemicrophone", { isActivating: false });
		if (edge === "pause" || edge === "stop") f.action(edge);
		if (edge === "deny") f.duplex.dispatch({ type: "deny" });
		if (edge === "offline") f.duplex.dispatch({ type: "disconnect", forbidden: false });
		if (edge === "disabled") f.tap.enabled = false;
		if (edge === "ended") {
			f.tap.stop();
			f.tap.dispatchEvent(new Event("ended"));
		}
		if (edge === "inactive") f.transition("inactive", f.session);
		if (edge === "revoked") f.grant.abort();
		if (edge === "policy") f.session.type = "ambient";
		const restore = () => {
			f.tap.muted = false;
			f.tap.dispatchEvent(new Event("unmute"));
		};
		if (edge === "clock-first") {
			restore();
			f.transition("running");
			f.stale({});
			f.transition("active", f.session);
		} else {
			f.transition("active", f.session);
			f.transition("running");
			assert.equal(f.processors.length, 2);
			if (edge !== "withheld") restore();
		}
		f.stale({});
		if (f.el.src) f.native();
		const valid = !["deny", "offline", "disabled", "ended", "inactive", "revoked", "policy"].includes(edge);
		const live = valid && !["mute", "headset", "withheld"].includes(edge);
		assert.equal(!f.el.paused, valid && !["paused", "pause", "stop"].includes(edge));
		assert.equal(f.processors.length, live ? 3 : 2);
		if (live) f.processors.at(-1).onaudioprocess(sample);
		if (edge === "mute" || edge === "headset") assert(f.duplex.muted && !f.duplex.inputRequested);
		assert.equal(f.events.filter((e) => e === "input").length, live ? 2 : 1);
		assert.equal(f.events.filter((e) => e === "capture").length, 1);
		assert.equal(f.log.filter((e) => e === "play").length, 1);
	});
}

for (const edge of ["prior", "active", "running"])
	test(`composer mute preserves playback proof at ${edge}`, async (t) => {
		const f = await muted("playing", false, edge === "prior");
		t.after(f.close);
		f.tap.muted = true;
		f.tap.dispatchEvent(new Event("mute"));
		f.interrupt();
		f.tap.muted = false;
		f.tap.dispatchEvent(new Event("unmute"));
		f.transition("suspended");
		f.transition("active", f.session);
		if (edge === "active") f.duplex.dispatch({ type: "mute", muted: true });
		f.transition("running");
		if (edge === "running") f.duplex.dispatch({ type: "mute", muted: true });
		f.native();
		f.stale({});
		assert(!f.el.paused && f.duplex.muted && !f.duplex.inputRequested);
		assert(!f.events.includes("input"));
	});

test("a new processor must verify handback before reading its first sample", async (t) => {
	const f = await muted("playing", false, false);
	t.after(f.close);
	f.interrupt();
	f.release();
	assert(f.events.includes("input-gap"));
	const fresh = f.processors.at(-1).onaudioprocess;
	f.room.owner = false;
	fresh({});
	f.room.owner = true;
	fresh({});
	f.native();
	assert(f.el.paused);
	assert(!f.events.includes("input"));
});
