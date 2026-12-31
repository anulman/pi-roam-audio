import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import { createDriver } from "../driver.ts";
import { route } from "../route.ts";
import { setup } from "./driver-fixture.mjs";

function solo(t) {
	const f = setup();
	t.after(() => f.grant.abort());
	window.top = window;
	document.createElement = () => f.el;
	const driver = createDriver(f.grant.signal, () => true, f.mix, undefined, f.frame);
	const policy = { ...f.settings, shared: false };
	driver.client.dispatch(policy);
	assert(!driver.begin());
	assert(!driver.prepareBackground());
	driver.client.dispatch({ ...policy, idleVoice: true });
	return { ...f, ...driver, policy };
}

for (const cause of [
	"grant",
	"pause",
	"stop",
	"configured",
	"off",
	"detach",
	"interrupt",
	"visibility",
	"track",
	"denied",
]) {
	test(`Voice without library does not bind Music and ends silence on ${cause}`, async (t) => {
		const f = solo(t);
		const lease = f.prepareBackground();
		assert(lease);
		lease.attach(f.ctx);
		await Promise.resolve();
		assert(f.el.paused && !f.el.src);
		assert(!lease.attached && !f.client.snapshot().prepared);
		navigator.userActivation.isActive = false;
		const interval = new AbortController();
		f.visibility("hidden");
		if (cause === "denied") f.el.block = Promise.reject(Error("denied"));
		lease.background(interval.signal, () => true);
		const url = f.el.src;
		assert.equal(resolveObjectURL(url).size, 240000);
		assert(f.el.loop && !f.el.muted && !f.el.paused);
		assert.equal(f.handlers.size, 0);
		assert.equal(f.client.snapshot().phase, "idle");
		switch (cause) {
			case "grant":
				f.grant.abort();
				break;
			case "pause":
			case "stop":
				f.client.dispatch({ type: cause });
				break;
			case "configured":
				f.client.dispatch(f.settings);
				break;
			case "off":
				f.client.dispatch(f.policy);
				break;
			case "detach":
				lease.cancel();
				break;
			case "interrupt":
				f.transition("interrupted", f.session);
				break;
			case "visibility":
				f.visibility("visible");
				interval.abort();
				break;
			case "track":
				interval.abort();
				break;
			case "denied":
				await new Promise((resolve) => setImmediate(resolve));
				break;
		}
		assert(!f.el.src && f.el.paused && !f.el.loop);
		assert.equal(resolveObjectURL(url), undefined);
		assert.equal(f.media.metadata, null);
		f.transition("active", f.session);
		assert(!f.el.src);
	});
}

for (const first of ["duplex", "binding"])
	test(`pending Voice blocks shared preparation until cancellation (${first} first)`, async (t) => {
		const f = solo(t);
		document.body = {};
		const a = {},
			b = {},
			pair = route(a, b, () => true),
			voice = new AbortController();
		t.after(() => pair.close());
		const open = () => pair.provider.provider(a).openDuplex(voice.signal);
		if (first === "duplex") open();
		const client = pair.client.driver(b, f.grant.signal);
		if (first === "binding") {
			assert.equal(client.voiceOutput(), "idle");
			open();
		}
		assert.equal(client.voiceOutput(), "pending");
		await Promise.resolve();
		const states = [];
		client.addEventListener("change", () => states.push(client.voiceOutput()));
		voice.abort();
		await Promise.resolve();
		assert.equal(states.at(-1), "idle");
		assert.equal(client.voiceOutput(), "idle");
		assert(!f.log.includes("play"));
	});

test("checking a solo Voice lease never interrupts the silent bed or held recovery", async (t) => {
	const f = solo(t);
	const { client } = f;
	assert.equal(client.voiceOutput(), "idle");
	const lease = f.prepareBackground();
	lease.attach(f.ctx);
	assert.equal(client.voiceOutput(), "solo");
	await Promise.resolve();
	f.visibility("hidden");
	lease.background(new AbortController().signal, () => true);
	const src = f.el.src;
	assert(src && f.el.loop);
	assert.equal(client.voiceOutput(), "solo");
	assert.equal(f.el.src, src);
	assert(!lease.idle.aborted);
	assert(f.quarantine(true));
	assert.equal(client.voiceOutput(), "held");
	assert(f.quarantine(false));
	assert.equal(client.voiceOutput(), "solo");
	assert(!lease.idle.aborted);
	const events = [];
	client.addEventListener("change", () => events.push(client.voiceOutput()));
	lease.cancel();
	await Promise.resolve();
	assert.equal(events.at(-1), "idle");
	assert(!f.el.src);
});

for (const first of ["range", "voice"])
	test(`explicit shared preparation keeps the inline range graph until Voice ends (${first} first)`, async (t) => {
		const f = solo(t);
		const { client } = f;
		f.frame.queue = Object.assign(new EventTarget(), {
			inline: true,
			voice() {},
			level() {},
			playing() {},
			select() {},
		});
		const start = () =>
			client.dispatch({
				type: "play",
				selection: {
					current: {
						id: "a",
						title: "a",
						size: 4096,
						mime: "audio/flac",
						rangeOnly: true,
						read: async () => new Uint8Array(42),
					},
				},
			});
		const settings = { ...f.settings, ranges: first === "voice" };
		assert(client.dispatch(settings));
		if (first === "range") {
			assert(start());
			await Promise.resolve();
		}
		const lease = f.begin();
		assert.equal(client.voiceOutput(), "pending");
		lease.attach(f.ctx);
		await Promise.resolve();
		assert.equal(client.voiceOutput(), "shared");
		assert.equal(client.preparedRoute(), "range");
		if (first === "voice") {
			assert(start());
			await Promise.resolve();
		}
		assert.equal(client.snapshot().phase, "playing");
		assert.equal(f.log.filter((x) => x === "play").length, 1);
		assert(client.dispatch({ ...settings, quiet: true }));
		assert.equal(client.snapshot().gain, 0.2);
		const attached = lease.attached();
		assert(attached && !attached.aborted);
		client.dispatch({ type: "stop" });
		assert.equal(client.voiceOutput(), "shared");
		assert(!attached.aborted);
		lease.cancel();
		assert.equal(client.voiceOutput(), "idle");
		assert(attached.aborted);
		client.dispatch({ ...f.policy, idleVoice: true });
		assert(f.prepareBackground());
		assert.equal(client.voiceOutput(), "solo");
	});

test("an unsuccessful primer does not make an active duplex available for takeover", async (t) => {
	const f = solo(t);
	const owner = new AbortController();
	f.voice(owner.signal);
	f.el.block = Promise.reject(Error("denied"));
	const lease = f.prepareBackground();
	await new Promise((r) => setImmediate(r));
	assert(lease.idle.aborted);
	assert.equal(f.client.voiceOutput(), "pending");
	owner.abort();
	await Promise.resolve();
	assert.equal(f.client.voiceOutput(), "idle");
	f.grant.abort();
	assert.equal(f.client.voiceOutput(), "held");
});
