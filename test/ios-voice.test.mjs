import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import { setup } from "./driver-fixture.mjs";
import { muted } from "./interruption-fixture.mjs";

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const desktop = { userAgent: "Macintosh", platform: "MacIntel" };
const sample = { inputBuffer: { sampleRate: 48000, getChannelData: () => new Float32Array(1) } };

for (const platform of [{ userAgent: "iPhone" }, { userAgent: "iPad" }, { ...desktop, maxTouchPoints: 5 }])
	for (const mode of ["idle", "voice", "paused"])
		test(`${platform.userAgent} ${mode}: live foreground → lock → headset mute → return keeps one MP3`, async (t) => {
			const f = await muted(mode, false, false, { platform, visible: true });
			t.after(f.close);
			assert(!document.hidden && !f.duplex.muted);
			const src = f.el.src;
			assert.equal(resolveObjectURL(src).type, "audio/mpeg");
			assert(f.el.loop && !f.el.paused);
			const count = f.log.length;
			f.visibility("hidden");
			f.action("togglemicrophone", { isActivating: false });
			f.stale(sample);
			assert(f.duplex.muted && !f.duplex.inputRequested);
			assert(f.el.loop && !f.el.paused && f.el.src === src);
			f.visibility("visible");
			f.duplex.roomReady();
			await settle();
			assert.equal(f.log.length, count);
			assert(f.el.loop && !f.el.paused && f.el.src === src);
			assert(!f.events.includes("input"));
			f.voice.abort();
			assert(!f.el.loop && f.el.paused && !f.el.src);
			assert.equal(resolveObjectURL(src), undefined);
		});

for (const platform of [{ ...desktop, maxTouchPoints: 0 }, { userAgent: "Android", maxTouchPoints: 5 }, {}])
	for (const mode of ["idle", "voice", "paused", "playing"])
		test(`${platform.userAgent ?? "unknown"} ${mode}: no silent takeover or control remapping`, async (t) => {
			const f = await muted(mode, false, false, { platform, visible: true });
			t.after(f.close);
			const never = () => {
				assert(!f.el.loop);
				assert.equal(f.log.filter((event) => event === "gesture").length, mode === "idle" ? 0 : 1);
			};
			never();
			const src = f.el.src;
			f.visibility("hidden");
			f.action("togglemicrophone", { isActivating: false });
			f.duplex.roomReady();
			await settle();
			assert.equal(f.el.src, src);
			never();
			if (mode === "paused") {
				f.action("pause");
				await settle();
				assert.equal(f.client.snapshot().phase, "paused");
				assert.equal(f.el.currentTime, 34);
				assert.equal(f.el.src, "https://example.test/A");
				f.action("play");
				await settle();
				assert.equal(f.client.snapshot().phase, "playing");
			}
			if (mode === "playing") {
				for (let i = 0; i < 2; i++) {
					f.el.ended = true;
					f.paused();
					f.el.dispatchEvent(new Event("ended"));
					await settle();
				}
				assert.equal(f.client.snapshot().phase, "ended");
				never();
			}
			f.client.dispatch({ type: "stop" });
			await settle();
			never();
			assert(f.duplex.muted && !f.events.includes("input"));
		});

for (const outcome of ["ready", "deny", "abort", "foreign", "offline", "pagehide"])
	test(`late welcome rechecks current authority: ${outcome}`, async (t) => {
		const f = await muted("voice", false, false, { visible: true, waiting: true });
		t.after(f.close);
		f.duplex.roomReady();
		assert(!f.el.loop);
		if (outcome === "deny") f.duplex.dispatch({ type: "deny" });
		if (outcome === "abort") f.voice.abort();
		if (outcome === "foreign") f.media.metadata = { title: "other player" };
		if (outcome === "offline") f.room.online = false;
		if (outcome === "pagehide") window.dispatchEvent(new Event("pagehide"));
		Object.assign(f.room, { owner: true, awaiting: false });
		f.duplex.roomReady();
		f.duplex.roomReady();
		assert.equal(!!f.el.loop, outcome === "ready");
		f.visibility("hidden");
		assert.equal(f.log.filter((x) => x === "gesture").length, outcome === "ready" ? 2 : 1);
	});

for (const action of ["pause", "play"])
	test(`confirmed foreground handback: registered ${action} resumes only the owned song`, async (t) => {
		const f = await muted("paused", true, true, { visible: true });
		t.after(f.close);
		assert(f.el.loop && !document.hidden);
		const stale = f.handlers.get("pause");
		f.action(action);
		await settle();
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.el.currentTime, 34);
		assert(!f.el.loop);
		f.action("pause");
		await settle();
		stale({});
		assert.equal(f.client.snapshot().phase, "paused");
		assert(f.el.loop && f.duplex.muted);
	});

for (const solo of [false, true])
	test(`room ready before primer: wait once, solo=${solo}`, async (t) => {
		const f = setup();
		t.after(() => f.grant.abort());
		navigator.userAgent = "iPhone";
		window.top = window;
		document.createElement = () => f.el;
		const gate = Promise.withResolvers();
		f.el.block = gate.promise;
		if (solo) f.client.dispatch({ ...f.settings, shared: false, idleVoice: true });
		const lease = solo ? f.prepareBackground() : f.begin();
		lease.attach(f.ctx);
		lease.background(new AbortController().signal, () => true);
		assert.equal(resolveObjectURL(f.el.src).type, "audio/wav");
		assert(!f.el.loop);
		gate.resolve();
		await settle();
		assert(f.el.loop && !f.el.paused);
		assert.equal(resolveObjectURL(f.el.src).type, "audio/mpeg");
		assert.equal(f.log.filter((x) => x === "gesture").length, 2);
	});

for (const edge of ["running", "interrupted", "lost"])
	test(`solo waits for initial context only: ${edge}`, async (t) => {
		const f = setup();
		t.after(() => f.grant.abort());
		navigator.userAgent = "iPhone";
		window.top = window;
		document.createElement = () => f.el;
		f.client.dispatch({ ...f.settings, shared: false, idleVoice: true });
		const lease = f.prepareBackground();
		f.ctx.state = "suspended";
		lease.attach(f.ctx);
		await Promise.resolve();
		const room = new AbortController();
		lease.background(room.signal, () => true);
		assert(!f.el.loop);
		if (edge === "lost") room.abort();
		if (edge === "interrupted") f.transition("interrupted");
		f.transition("running");
		assert.equal(!!f.el.loop, edge === "running");
		f.transition("suspended");
		f.transition("running");
		assert(!f.el.loop);
	});

test("non-iOS error does not start silence", async (t) => {
	const f = await muted("playing", true, true, { platform: { userAgent: "Android" } });
	t.after(f.close);
	f.el.error = { code: 3 };
	f.el.dispatchEvent(new Event("error"));
	f.el.error = null;
	await settle();
	assert.equal(f.client.snapshot().phase, "error");
	assert(!f.el.loop && f.el.paused);
	assert.equal(f.log.filter((event) => event === "gesture").length, 1);
});

for (const action of ["visible", "interrupted", "stopped"])
	test(`foreground can wake muted output without Music or microphone input: ${action}`, async (t) => {
		const f = await muted("paused");
		t.after(f.close);
		const plays = f.log.length;
		let wakes = 0;
		f.ctx.resume = async () => {
			wakes++;
			f.transition("running");
		};
		f.transition("suspended");
		assert.equal(wakes, 0);
		if (action === "interrupted") f.transition("interrupted", f.session);
		if (action === "stopped") f.voice.abort();
		f.visibility("visible");
		await settle();
		assert.equal(wakes, action === "visible" ? 1 : 0);
		assert(f.duplex.muted && !f.duplex.inputRequested);
		assert(!f.events.includes("input"));
		assert(!f.log.slice(plays).includes("play"));
	});

for (const action of ["success", "mute", "stop", "hidden", "deny", "interrupt", "track", "offline"])
	test(`one unmute tap survives an asynchronous clock wake: ${action}`, async (t) => {
		const f = await muted("voice", false, true, { visible: true });
		t.after(f.close);
		const wake = Promise.withResolvers();
		f.ctx.resume = () => wake.promise;
		f.ctx.state = "suspended";
		f.duplex.dispatch({ type: "mute", muted: false });
		assert(f.duplex.muted && f.duplex.inputRequested);
		if (action === "mute") f.duplex.dispatch({ type: "mute", muted: true });
		if (action === "stop") f.voice.abort();
		if (action === "hidden") f.visibility("hidden");
		if (action === "deny") f.duplex.dispatch({ type: "deny" });
		if (action === "interrupt") {
			f.transition("interrupted", f.session);
			f.transition("active", f.session);
		}
		if (action === "track") f.tap.stop();
		if (action === "offline") f.room.online = false;
		f.transition("running");
		wake.resolve();
		await settle();
		f.processors.at(-1).onaudioprocess?.(sample);
		assert.equal(f.events.includes("input"), action === "success");
		assert.equal(f.duplex.muted, action !== "success");
		assert.equal(f.events.filter((event) => event === "capture").length, 1);
	});
