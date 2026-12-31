import assert from "node:assert/strict";
import test from "node:test";
import { DeviceHub } from "../devices.ts";
import { createDuplex } from "../duplex/index.ts";
import { voiceSystem } from "../system.ts";
import { mic, scope, setup, speaker } from "./devices-fixture.mjs";
import { setup as transport } from "./driver-fixture.mjs";

class Click extends Event {
	get isTrusted() {
		return true;
	}
	get currentTarget() {
		return document;
	}
}
const click = () => new Click("click");

test("only explicit devices follow a live owner across reload, never the reported default", async () => {
	const { hub, target, voice, adapter, phase, calls } = setup();
	adapter.muted = () => "headset";
	hub.renderer(target);
	phase("active");
	voice.captured(scope, mic.deviceId);
	await hub.refresh();
	assert(!hub.checkpoint(scope).input);
	phase("stopped");
	for (const row of hub.snapshot(scope).devices)
		assert.equal(await hub.activate(row.kind, click(), row.handle, scope), "requested");
	phase("active");
	const saved = hub.checkpoint(scope);
	assert.equal(saved.input, mic.deviceId);
	assert.equal(saved.output, speaker.deviceId);
	assert.equal(hub.checkpoint({ ...scope, conversation: "other" }), undefined);
	assert.doesNotMatch(JSON.stringify(hub.snapshot(scope)), /private-/);
	phase("stopped");
	assert(!hub.checkpoint(scope));
	assert.equal(await hub.activate("input", click(), hub.snapshot(scope).devices[0].handle, scope), "requested");
	phase("active");
	assert(!hub.checkpoint(scope).input);
	assert.equal(calls.at(-1), "");
	const fresh = setup();
	fresh.adapter.muted = () => true;
	const { start } = fresh.hub.resume(scope, saved.voice, undefined, saved);
	assert(!start(new Event("click")));
	assert.deepEqual(fresh.calls, []);
	assert(start(click()));
	assert.deepEqual(fresh.calls, [mic.deviceId, "start"]);
	fresh.grant.abort();
	assert(!start(click()));
});

for (const outcome of ["ok", "denied", "wrong", "unsupported", "revoked"]) {
	test(`both outputs bind before microphone access or music playback: ${outcome}`, async (t) => {
		const hub = new DeviceHub();
		const f = transport(hub);
		hub.enable();
		const { signal } = f.grant;
		t.after(() => f.grant.abort());
		const current = () => !signal.aborted;
		const devices = hub.provider(signal, current);
		const system = voiceSystem(signal, current, f.mix, () => undefined, hub);
		const pending = Promise.withResolvers();
		const captures = [];
		navigator.mediaDevices = {
			async getUserMedia({ audio }) {
				captures.push(audio);
				return { getTracks: () => [] };
			},
		};
		f.el.setSinkId = async (id) => {
			if (outcome === "denied") throw Error("private-sink");
			f.el.sinkId = id;
		};
		if (outcome !== "unsupported")
			f.ctx.setSinkId = async (id) => {
				await pending.promise;
				f.ctx.sinkId = outcome === "wrong" ? "wrong" : id;
			};
		let capture;
		devices.attachVoice(
			{
				scope,
				canStart: () => true,
				phase: () => "stopped",
				muted: () => true,
				start() {
					capture = system.capture({});
					return true;
				},
			},
			signal,
		);
		hub.client(signal, current, () => {}).attachResume({ ready: () => true, play: f.play }, signal);
		const { start, play } = hub.resume(scope, "muted", { id: "queue", agent: false }, { output: speaker.deviceId });
		assert.deepEqual(f.log, []);
		assert(play(click()));
		assert(start(click()));
		const done = outcome === "ok" ? capture : assert.rejects(capture, /Previous speaker unavailable/);
		await Promise.resolve();
		assert.deepEqual(captures, []);
		assert(!f.log.includes("play"));
		if (outcome === "revoked") f.grant.abort();
		pending.resolve();
		await done;
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(captures.length, outcome === "ok" ? 1 : 0);
		assert.equal(f.log.includes("play"), outcome === "ok");
		if (outcome === "ok") {
			assert.equal(f.el.sinkId, speaker.deviceId);
			assert.equal(f.ctx.sinkId, speaker.deviceId);
		}
	});
}

test("a browser returning another microphone stops that track without reading, sending or retrying", async (t) => {
	const { hub, grant, adapter, mediaDevices } = setup();
	globalThis.addEventListener = window.addEventListener.bind(window);
	globalThis.removeEventListener = window.removeEventListener.bind(window);
	t.after(() => grant.abort());
	const requests = [];
	const events = [];
	const track = {
		getSettings: () => ({ deviceId: "wrong" }),
		async applyConstraints() {},
		stop() {
			events.push("stop");
		},
	};
	mediaDevices.getUserMedia = async ({ audio }) => {
		requests.push(audio.deviceId);
		return { getTracks: () => [track], getAudioTracks: () => [track] };
	};
	const duplex = createDuplex(
		grant.signal,
		voiceSystem(
			grant.signal,
			() => true,
			{},
			() => undefined,
			hub,
		),
	);
	let input, capture;
	adapter.muted = () => true;
	adapter.select = (id) => {
		input = id;
		return true;
	};
	adapter.start = (_, muted) => {
		capture = duplex.start({ trace: () => () => {}, emit: (e) => events.push(e.type) }, input, muted);
		return true;
	};
	assert(hub.resume(scope, "muted", undefined, { input: mic.deviceId }).start(click()));
	await assert.rejects(capture, { name: "OverconstrainedError" });
	assert.deepEqual(requests, [{ exact: mic.deviceId }]);
	assert.deepEqual(events, ["stop"]);
});
