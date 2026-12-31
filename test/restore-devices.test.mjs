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
	const { hub, target, voice, phase, calls } = setup();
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
	const startVoice = fresh.adapter.start;
	fresh.adapter.start = (event, ...options) => {
		assert.deepEqual(options, []);
		return startVoice(event);
	};
	const { start } = fresh.hub.resume(scope, saved.voice, undefined, saved);
	assert(!start(new Event("click")));
	assert.deepEqual(fresh.calls, []);
	assert(start(click()));
	assert.deepEqual(fresh.calls, [mic.deviceId, "start"]);
	fresh.grant.abort();
	assert(!start(click()));
});

for (const outcome of ["ok", "denied", "wrong", "unsupported", "revoked", "changed"]) {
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
				start() {
					capture = system.capture({});
					return true;
				},
			},
			signal,
		);
		hub.client(signal, current, () => {}).attachResume({ ready: () => true, play: f.play }, signal);
		const { start, play } = hub.resume(scope, true, { id: "queue", agent: false }, { output: speaker.deviceId });
		assert.deepEqual(f.log, []);
		assert(play(click()));
		assert(start(click()));
		const done = outcome === "ok" ? capture : assert.rejects(capture, /Previous speaker unavailable/);
		await Promise.resolve();
		assert.deepEqual(captures, []);
		assert(!f.log.includes("play"));
		if (outcome === "revoked") f.grant.abort();
		if (outcome === "changed") f.el.sinkId = "other";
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
	adapter.select = (id) => {
		input = id;
		return true;
	};
	adapter.start = () => {
		capture = duplex.start({ trace: () => () => {}, emit: (e) => events.push(e.type) }, input);
		return true;
	};
	assert(hub.resume(scope, true, undefined, { input: mic.deviceId }).start(click()));
	await assert.rejects(capture, { name: "OverconstrainedError" });
	assert.deepEqual(requests, [{ exact: mic.deviceId }]);
	assert.deepEqual(events, ["stop"]);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
function restoreMusic(t, agent = false) {
	const hub = new DeviceHub();
	const f = transport(hub);
	hub.enable();
	const gate = Promise.withResolvers();
	f.el.setSinkId = async (id) => {
		await gate.promise;
		f.el.sinkId = id;
	};
	const port = f.client.devices;
	port.attachResume({ ready: () => true, play: f.play }, f.grant.signal);
	if (agent) port.attachPlayer(() => f.play, f.grant.signal, scope);
	const { play } = hub.resume(scope, undefined, { id: "cue", agent }, { output: speaker.deviceId });
	t.after(() => {
		gate.resolve();
		f.grant.abort();
	});
	return { ...f, gate, port, restore: () => play(click()) };
}

for (const end of ["success", "denial", "pause", "stop", "timeout"]) {
	test(`speaker restore refuses competing starts without replay: ${end}`, async (t) => {
		const timeout = new AbortController();
		if (end === "timeout") t.mock.method(AbortSignal, "timeout", () => timeout.signal);
		const f = restoreMusic(t, end === "success");
		assert(f.restore());
		await tick();
		if (end === "pause" || end === "stop") assert(f.client.dispatch({ type: end }));
		if (end === "timeout") {
			timeout.abort();
			await tick();
			assert.equal(f.client.snapshot().phase, "error");
		}
		for (const type of ["next", "previous", "play", "seek"]) assert(!f.client.dispatch({ type, position: 10 }));
		assert(!f.play());
		assert(!f.log.includes("play"));
		if (end === "denial") f.gate.reject(Error());
		else f.gate.resolve();
		await tick();
		assert.equal(f.log.filter((x) => x === "play").length, end === "success" ? 1 : 0);
		if (end === "success") {
			assert.equal(f.client.snapshot().id, "A");
			assert(f.client.dispatch({ type: "next" }));
			await tick();
			assert.equal(f.client.snapshot().id, "B");
		} else assert(!f.play());
	});
}

test("a synchronous open failure cancels the speaker wait even before the abort listener runs", async (t) => {
	const f = restoreMusic(t);
	f.frame.open = () => {
		throw Error("invalid media");
	};
	assert(!f.restore());
	await tick();
	f.gate.resolve();
	await tick();
	assert(!f.log.includes("play"));
});

test("recovery verifies a trusted choice on the stopped renderer and still needs Play", async (t) => {
	const f = restoreMusic(t);
	Object.assign(window, { navigator, document, isSecureContext: true, origin: "https://example.invalid" });
	document.defaultView = window;
	f.el.ownerDocument = document;
	navigator.mediaDevices = { enumerateDevices: async () => [speaker] };
	assert(f.restore());
	f.gate.reject(Error());
	await tick();
	await f.port.refresh();
	const row = f.port.snapshot().devices[0];
	assert(row.selectable);
	assert.equal(await f.port.activate("output", new Event("click"), row.handle), "gesture");
	f.el.setSinkId = async () => {};
	assert.equal(await f.port.activate("output", click(), row.handle), "failed");
	assert.equal(f.port.snapshot().currentOutput, undefined);
	assert(!f.play());
	f.el.setSinkId = async (id) => {
		f.el.sinkId = id;
	};
	assert.equal(await f.port.activate("output", click(), row.handle), "requested");
	assert.equal(f.port.snapshot().currentOutput, speaker.label);
	assert(!f.log.includes("play"));
	assert(f.play());
	await tick();
	assert.equal(f.client.snapshot().phase, "playing");
	f.el.sinkId = "another";
	assert.equal(f.port.snapshot().currentOutput, undefined);
	f.action("nexttrack");
	assert.equal(f.client.snapshot().id, "A");
});

for (const inline of [false, true]) {
	test(`starting Voice does not move restored playback to a default graph (inline ${inline})`, async (t) => {
		const f = restoreMusic(t);
		if (inline)
			f.frame.queue = {
				inline,
				select() {},
				playing() {},
				voice() {},
				level() {},
				addEventListener() {},
				quarantine() {},
			};
		assert(f.restore());
		f.gate.resolve();
		await tick();
		const lease = f.begin();
		lease.attach(f.ctx);
		await tick();
		assert(!f.log.includes("attach"));
		assert.equal(f.el.sinkId, speaker.deviceId);
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.log.filter((x) => x === "play").length, 1);
	});
}
