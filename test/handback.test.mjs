import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
function bed(f) {
	assert(f.el.loop && !f.el.paused && f.el.src.startsWith("blob:"));
	assert(f.system.attached());
	assert.equal(f.events.filter((x) => x === "capture").length, 1);
	assert(!f.events.includes("input"));
}
async function finish(f) {
	f.el.ended = true;
	f.paused();
	f.el.dispatchEvent(new Event("ended"));
	await settle();
}
for (const when of ["before hide", "while hidden", "media session", "native", "unknown"])
	test(`hand back on pause ${when}, preserve position and explicit controls`, async (t) => {
		const f = await muted(when === "before hide" ? "paused" : "playing", true);
		t.after(f.close);
		if (when === "unknown") {
			f.visibility("visible");
			f.visibility("unknown");
		}
		if (when === "native") f.paused();
		else if (when === "media session") f.action("pause");
		else if (when !== "before hide") f.client.dispatch({ type: "pause" });
		await settle();
		bed(f);
		assert.equal(f.client.snapshot().phase, "paused");
		assert.equal(f.client.snapshot().position, 34);
		const events = [];
		for (const type of ["seeking", "seeked"]) f.client.addEventListener(type, () => events.push(type));
		f.action("seekforward", { seekOffset: 3 });
		assert.deepEqual(events, ["seeking", "seeked"]);
		assert.equal(f.client.snapshot().position, 37);
		bed(f);
		f.action("play");
		await settle();
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.el.currentTime, 37);
		assert(!f.el.loop);
		assert(f.duplex.muted);
	});
for (const timing of ["hidden", "visible", "mute after hide"])
	test(`Next wins; only terminal end hands back: ${timing}`, async (t) => {
		const f = await muted("playing", true, timing !== "mute after hide");
		t.after(f.close);
		if (timing === "visible") f.visibility("visible");
		if (timing === "mute after hide") f.action("togglemicrophone", { isActivating: false });
		await finish(f);
		assert.equal(f.client.snapshot().id, "B");
		assert.equal(f.client.snapshot().phase, "playing");
		assert(!f.el.loop);
		await finish(f);
		if (timing === "visible") {
			bed(f);
			f.visibility("hidden");
		}
		await settle();
		bed(f);
		assert.equal(f.client.snapshot().phase, "ended");
		assert.equal(f.client.snapshot().id, "B");
		f.action("play");
		await settle();
		assert.equal(f.el.currentTime, 0);
		assert.equal(f.client.snapshot().phase, "playing");
	});
for (const stage of ["hardware", "processor", "track", "ui"])
	test(`activation cannot open muted input across handback: ${stage}`, async (t) => {
		const f = await muted("playing", stage !== "ui");
		t.after(f.close);
		if (stage === "track") f.tap.muted = true;
		if (["track", "processor"].includes(stage)) f.action("togglemicrophone", { isActivating: true });
		const stale = stage === "processor" ? f.processors.at(-1).onaudioprocess : f.stale;
		f.action("pause");
		await settle();
		bed(f);
		const count = f.processors.length;
		f.tap.muted = false;
		f.tap.dispatchEvent(new Event("unmute"));
		stale({});
		for (const state of ["hidden", "visible"]) {
			f.visibility(state);
			f.action("togglemicrophone", { isActivating: true });
			f.action("togglemicrophone", { isActivating: false });
			f.action("togglemicrophone", { isActivating: true });
			assert.equal(f.processors.length, count);
			assert(f.duplex.muted && !f.duplex.inputRequested);
			assert(!f.events.includes("input"));
		}
		f.duplex.dispatch({ type: "mute", muted: false });
		f.processors
			.at(-1)
			.onaudioprocess({ inputBuffer: { sampleRate: 48000, getChannelData: () => new Float32Array(1) } });
		assert(!f.duplex.muted);
		assert.equal(f.events.filter((x) => x === "input").length, 1);
		assert.equal(f.client.snapshot().phase, "paused");
	});
for (const cause of [
	"pagehide",
	"disconnect",
	"hold",
	"interruption",
	"stop Voice",
	"resume",
	"metadata",
	"OS pause",
	"denial",
])
	test(`no stale handback or retry: ${cause}`, async (t) => {
		const f = await muted("playing");
		t.after(f.close);
		const attempts = () => f.log.filter((x) => x === "gesture").length;
		const prior = attempts();
		f.action("pause");
		switch (cause) {
			case "pagehide":
				window.dispatchEvent(new Event("pagehide"));
				break;
			case "disconnect":
				f.duplex.dispatch({ type: "disconnect", forbidden: true });
				break;
			case "hold":
				assert(f.quarantine(true));
				break;
			case "interruption":
				f.interrupt();
				f.release();
				break;
			case "stop Voice":
				f.voice.abort();
				break;
			case "resume":
				f.action("play");
				break;
			case "metadata":
				f.media.metadata = { title: "other" };
				break;
			case "OS pause":
				await settle();
				bed(f);
				f.paused();
				break;
			case "denial":
				f.el.play = () => {
					f.log.push("gesture");
					return Promise.reject(Error());
				};
				break;
		}
		await settle();
		assert(!f.el.loop);
		assert.equal(attempts() - prior, ["OS pause", "denial"].includes(cause) ? 1 : 0);
		assert(!f.events.includes("input"));
	});
for (const event of ["stop", "error", "next failure", "buffering"])
	test(`handback vs ${event}`, async (t) => {
		const f = await muted("playing", true);
		t.after(f.close);
		if (event === "buffering") {
			f.el.dispatchEvent(new Event("waiting"));
			f.el.dispatchEvent(new Event("stalled"));
			await settle();
			assert(!f.el.loop);
			return;
		}
		if (event === "stop") f.action("stop");
		else if (event === "error") {
			f.el.error = { code: 3 };
			f.el.dispatchEvent(new Event("error"));
			f.el.error = null;
		} else {
			f.frame.open = () => {
				throw Error();
			};
			await finish(f);
		}
		await settle();
		bed(f);
		assert.equal(f.client.snapshot().phase, event === "stop" ? "idle" : "error");
		f.voice.abort();
		assert(!f.el.loop);
	});

test("a released source cannot fail its restored occurrence", async (t) => {
	const f = await muted("playing", false);
	t.after(f.close);
	const open = f.frame.open;
	const failures = [];
	f.frame.open = (...args) => {
		failures.push(args[3]);
		return open(...args);
	};
	await finish(f);
	f.action("pause");
	await settle();
	bed(f);
	f.action("play");
	await settle();
	assert.equal(failures.length, 2);
	failures[0]();
	assert.equal(f.client.snapshot().phase, "playing");
});

test("an unconfirmed loop is not pause proof for a hidden start", async (t) => {
	const f = await muted("voice", false, false, { waiting: true, visible: true });
	Object.assign(f.room, { owner: true, awaiting: false });
	t.after(f.close);
	f.el.ownerDocument.defaultView = Object.assign(window, f.el.ownerDocument.defaultView);
	f.visibility("visible");
	const trial = Promise.withResolvers();
	f.el.block = trial.promise;
	f.visibility("hidden");
	assert(f.el.loop);
	f.el.block = undefined;
	assert(!f.play());
	trial.resolve();
	await settle();
	assert.equal(f.client.snapshot().phase, "error");
	assert(f.el.paused && !f.el.loop);
});
for (const route of ["idle", "voice"])
	test(`${route}: unknown visibility at startup protects mute across visible return`, async (t) => {
		const f = await muted(route, true, true, { waiting: true, visible: true });
		Object.assign(f.room, { owner: true, awaiting: false });
		t.after(f.close);
		f.visibility("visible");
		assert(!f.el.loop);
		f.visibility(undefined);
		await settle();
		assert(f.el.loop && !f.el.paused);
		f.action("togglemicrophone", { isActivating: true });
		assert(f.duplex.muted && !f.duplex.inputRequested);
		f.visibility("visible");
		assert(f.el.loop);
		f.action("togglemicrophone", { isActivating: true });
		assert(!f.duplex.inputRequested);
	});

for (const mode of ["idle", "voice"])
	test(`idle ${mode} is not a music pause or stop target`, async (t) => {
		const f = await muted(mode, true);
		t.after(f.close);
		const url = f.el.src;
		for (const type of ["pause", "stop"]) {
			f.client.dispatch({ type });
			assert(f.el.loop && !f.el.paused);
			assert.equal(f.el.src, url);
		}
		f.voice.abort();
		assert(f.el.paused && !f.el.loop && !f.el.src);
	});
