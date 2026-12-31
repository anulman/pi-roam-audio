import assert from "node:assert/strict";
import test from "node:test";
import { mic, scope, setup, speaker } from "./devices-fixture.mjs";

test("discovery needs an explicit entry point and does not send browser IDs or open a microphone", async () => {
	const { hub, calls, voice, grant } = setup();
	document.dispatchEvent(new Event("resume"));
	assert.deepEqual(calls, []);
	assert.equal(await hub.refresh(), "ok");
	assert.deepEqual(calls, ["list"]);
	const snapshot = hub.snapshot(scope);
	assert.doesNotMatch(JSON.stringify(snapshot), /private-/);
	assert.deepEqual(
		snapshot.devices.map((d) => d.label),
		["Studio microphone", "Headphones"],
	);
	assert(snapshot.canStartVoice && snapshot.canSelectInput && !snapshot.canSelectOutput);
	assert.equal(await hub.activate("start-voice", new Event("click"), undefined, scope), "gesture");
	assert.deepEqual(calls, ["list"]);
	voice.captured(scope, mic.deviceId);
	await new Promise((resolve) => setImmediate(resolve));
	assert(hub.snapshot(scope).devices[0].active);
	assert(!hub.snapshot({ ...scope, conversation: "another" }).devices[0].active);
	assert.equal(hub.snapshot({ ...scope, conversation: "another" }).voice, "unavailable");
	grant.abort();
	assert(!hub.snapshot(scope).canStartVoice);
	assert.equal(voice.snapshot().status, "stale");
});
test("latest discovery wins; denied, unsupported and hidden labels remain distinct", async () => {
	const { hub, mediaDevices } = setup();
	const open = Promise.withResolvers();
	mediaDevices.enumerateDevices = () => open.promise;
	const first = hub.refresh();
	mediaDevices.enumerateDevices = async () => [
		{ ...speaker, label: "" },
		{ ...mic, label: "private-group" },
		{ ...mic, deviceId: "" },
	];
	assert.equal(await hub.refresh(), "hidden");
	open.resolve([speaker]);
	assert.equal(await first, "stale");
	assert.deepEqual(
		hub.snapshot().devices.map((d) => d.label),
		["Speaker 1", "Microphone 1"],
	);
	mediaDevices.enumerateDevices = async () => {
		throw new DOMException("private-input", "NotAllowedError");
	};
	assert.equal(await hub.refresh(), "denied");
	assert.deepEqual(hub.snapshot().devices, []);
	delete mediaDevices.enumerateDevices;
	assert.equal(await hub.refresh(), "unsupported");
});
test("only the current direct renderer can expose a picker or a matching speaker", async () => {
	const { hub, target, el, calls } = setup();
	let available = [];
	const win = {
		...window,
		navigator: {
			mediaDevices: {
				async enumerateDevices() {
					return available;
				},
			},
		},
	};
	win.document = { defaultView: win };
	el.ownerDocument = win.document;
	hub.renderer(target);
	await hub.refresh();
	assert(hub.snapshot().canPick && !hub.snapshot().canSelectOutput);
	available = [speaker];
	await hub.refresh();
	assert(hub.snapshot().canSelectOutput);
	const { handle } = hub.snapshot().devices[1];
	assert(hub.offer("output", scope, handle));
	assert.equal(await hub.activate("picker", new Event("click")), "gesture");
	assert.deepEqual(calls, ["list", "list"]);
	win.document = {};
	assert(!hub.snapshot().canPick);
	hub.renderer({ ...target, key: {}, shared: true });
	assert(!hub.snapshot().canSelectOutput && !hub.snapshot().canPick);
});
test("devicechange retires handles and loss during collection cannot repopulate a new page", async () => {
	const { hub, mediaDevices } = setup();
	await hub.refresh();
	const prior = hub.snapshot().devices[0];
	mediaDevices.dispatchEvent(new Event("devicechange"));
	assert(!hub.offer("input", scope, prior.handle));
	await new Promise((resolve) => setImmediate(resolve));
	assert.notEqual(hub.snapshot().devices[0].handle, prior.handle);
	const collecting = hub.refresh();
	hub.reset();
	hub.enable();
	assert.equal(await collecting, "stale");
	assert.deepEqual(hub.snapshot().devices, []);
});

test("the running graph owns shared selection even when no native track plays", async () => {
	const { hub, target, grant } = setup();
	const context = Object.assign(new EventTarget(), { state: "running", async setSinkId() {} });
	hub.duplex(context, grant.signal, () => true);
	await hub.refresh();
	assert(hub.snapshot().canSelectOutput && !hub.snapshot().canPick);
	hub.renderer({ ...target, shared: true, context });
	await hub.refresh();
	assert(hub.snapshot().canSelectOutput);
	hub.renderer();
	context.state = "suspended";
	context.dispatchEvent(new Event("statechange"));
	assert(!hub.snapshot().canSelectOutput);
	context.state = "running";
	context.dispatchEvent(new Event("statechange"));
	await hub.refresh();
	assert(hub.snapshot().canSelectOutput);
	grant.abort();
	assert(!hub.snapshot().canSelectOutput);
});

test("only the live output port labels an exact known sink without discovery", async () => {
	const { hub, grant, el, target, calls, voice, mediaDevices } = setup();
	const port = hub.client(
		grant.signal,
		() => true,
		() => {},
	);
	hub.renderer(target);
	el.sinkId = speaker.deviceId;
	assert.equal(port.snapshot().currentOutput, undefined);
	assert.deepEqual(calls, []);
	await port.refresh();
	assert.equal(port.snapshot().currentOutput, "Headphones");
	assert.equal(voice.snapshot().currentOutput, undefined);
	assert.equal(hub.snapshot().currentOutput, undefined);
	assert(!JSON.stringify(port.snapshot()).includes("private-"));
	for (const id of ["", undefined, {}, "other", "default"]) {
		el.sinkId = id;
		assert.equal(port.snapshot().currentOutput, undefined);
	}
	el.sinkId = speaker.deviceId;
	el.paused = true;
	assert.equal(port.snapshot().currentOutput, undefined);
	el.paused = false;
	document.visibilityState = "hidden";
	assert.equal(port.snapshot().currentOutput, undefined);
	document.visibilityState = "visible";
	assert.deepEqual(calls, ["list"]);
	for (const label of ["", speaker.deviceId, speaker.groupId]) {
		mediaDevices.enumerateDevices = async () => [{ ...speaker, label }];
		await port.refresh();
		assert.equal(port.snapshot().currentOutput, undefined);
	}
	mediaDevices.enumerateDevices = async () => [speaker, { ...speaker, deviceId: "default", label: "Default" }];
	await port.refresh();
	assert(port.snapshot().devices[1].systemDefault);
	assert.equal(port.snapshot().currentOutput, "Headphones");
	grant.abort();
	assert.equal(port.snapshot().currentOutput, undefined);
});
