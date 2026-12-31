import assert from "node:assert/strict";
import test from "node:test";
import { muted } from "./interruption-fixture.mjs";

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
async function setup(t) {
	const f = await muted("playing", true);
	t.after(f.close);
	return f;
}
function paused(f) {
	const s = f.client.snapshot();
	assert.equal(s.phase, "paused");
	assert.equal(s.id, "A");
	assert.equal(s.position, 34);
	assert(f.el.loop && !f.el.paused);
	assert.equal(f.log.filter((x) => x === "play").length, 1);
}
for (const action of ["play", "pause"])
	test(`confirmed parked silence: Media Session ${action} resumes the same occurrence once`, async (t) => {
		const f = await setup(t);
		const old = f.handlers.get("pause");
		const title = f.media.metadata;
		old({ action: "pause" });
		await settle();
		paused(f);
		old({ action: "pause" });
		f.client.dispatch({ type: "pause" });
		f.action("togglemicrophone", { isActivating: true });
		await settle();
		paused(f);
		f.action("seekto", { seekTime: 41.125 });
		if (action === "pause") f.media.playbackState = "none";
		const resume = f.handlers.get(action);
		resume({ action });
		resume({ action });
		f.el.dispatchEvent(new Event("pause"));
		await settle();
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.client.snapshot().id, "A");
		assert.equal(f.el.currentTime, 41.125);
		assert.equal(f.media.metadata, title);
		assert.equal(f.el.src, "https://example.test/A");
		assert(!f.el.loop);
		assert.equal(f.log.filter((x) => x === "play").length, 2);
		assert(f.duplex.muted && !f.duplex.inputRequested);
		assert(!f.events.includes("input"));
		assert.equal(f.events.filter((x) => x === "capture").length, 1);
		f.action("pause");
		await settle();
		assert(f.el.loop);
		assert.equal(f.client.snapshot().phase, "paused");
		if (action === "pause") {
			resume({ action });
			await settle();
			assert(f.el.loop);
			assert.equal(f.client.snapshot().phase, "paused");
		}
	});
for (const cause of [
	"pending",
	"raw",
	"interruption",
	"suspended",
	"inactive",
	"focus",
	"metadata",
	"disabled",
	"room",
	"voice",
	"revoke",
	"stop",
	"next",
	"same-id",
	"ended",
	"visible",
])
	test(`no Pause translation: ${cause}`, async (t) => {
		const f = await setup(t);
		const block = Promise.withResolvers();
		if (cause === "pending") f.el.block = block.promise;
		if (cause === "ended") {
			for (let i = 0; i < 2; i++) {
				f.el.ended = true;
				f.paused();
				f.el.dispatchEvent(new Event("ended"));
				await settle();
			}
			assert.equal(f.client.snapshot().phase, "ended");
			assert(f.el.loop);
		} else {
			f.action("pause");
			await settle();
			paused(f);
		}
		const old = f.handlers.get("pause");
		const count = f.log.filter((x) => x === "play").length;
		switch (cause) {
			case "pending":
				old({});
				block.resolve();
				await settle();
				break;
			case "raw":
				f.paused();
				break;
			case "interruption":
				f.interrupt();
				f.release();
				break;
			case "suspended":
				f.transition("suspended");
				break;
			case "inactive":
				f.transition("inactive", f.session);
				break;
			case "focus":
				f.media.playbackState = "paused";
				break;
			case "metadata":
				f.media.metadata = { title: "other" };
				break;
			case "disabled":
				f.tap.enabled = false;
				break;
			case "room":
				f.room.online = false;
				break;
			case "voice":
				f.voice.abort();
				break;
			case "revoke":
				f.grant.abort();
				break;
			case "stop":
				f.action("stop");
				break;
			case "next":
				f.action("nexttrack");
				await settle();
				assert.equal(f.client.snapshot().id, "B");
				break;
			case "same-id":
				assert(
					f.client.dispatch({
						type: "queue",
						selection: {
							current: { id: "A", title: "new", size: 42, mime: "audio/flac", read: () => assert.fail() },
						},
					}),
				);
				break;
			case "visible":
				f.visibility("visible");
				break;
		}
		old({ action: "pause" });
		await settle();
		assert.notEqual(f.client.snapshot().phase, "playing");
		assert.equal(f.log.filter((x) => x === "play").length, count);
		assert(!f.events.includes("input"));
	});
for (const order of ["stop first", "hide first"])
	for (const prior of ["none", "paused"])
		test(`new handback preserves ${prior} admission, ${order}`, async (t) => {
			const f = await setup(t);
			f.el.ownerDocument.defaultView = Object.assign(window, f.el.ownerDocument.defaultView);
			if (order === "stop first") f.visibility("visible");
			const pause = f.el.pause.bind(f.el);
			f.el.pause = () => {
				pause();
				f.media.playbackState = prior;
			};
			f.action("stop");
			if (order === "stop first") f.visibility("hidden");
			await settle();
			assert(f.el.loop);
			const src = f.el.src;
			f.action("togglemicrophone", { isActivating: true });
			assert(f.duplex.muted && !f.duplex.inputRequested);
			const selection = {
				current: { id: "new", title: "new", size: 8192, mime: "audio/flac", read: () => assert.fail() },
			};
			const request = { type: "play", selection };
			if (prior === "paused") {
				assert(!f.client.dispatch(request));
				assert.equal(f.el.src, src);
				assert(f.el.loop);
				assert.equal(f.client.snapshot().phase, "idle");
				assert(
					!f.client.dispatch({
						...request,
						explicitRequest: true,
						selection: { current: { ...selection.current, available: () => false } },
					}),
				);
				assert.equal(f.el.src, src);
				assert(f.client.dispatch({ ...request, explicitRequest: true }));
			} else assert(f.client.dispatch(request));
			await settle();
			assert.equal(f.client.snapshot().phase, "playing");
			assert.equal(f.client.snapshot().id, "new");
			assert(!f.el.loop);
		});
for (const order of ["voice first", "pause first", "parked"])
	test(`Voice off preserves the Music occurrence, queue, cue and controls: ${order}`, async (t) => {
		const f = await setup(t);
		const meta = f.media.metadata;
		const stopped = [];
		f.client.addEventListener("native-stop", (e) => stopped.push(e.detail));
		if (order === "voice first") f.voice.abort();
		f.action("pause");
		if (order === "parked") {
			await settle();
			paused(f);
		}
		f.voice.abort();
		await settle();
		assert(!f.el.loop && f.el.paused);
		assert.equal(f.client.snapshot().id, "A");
		assert.equal(f.client.snapshot().phase, "paused");
		assert.equal(f.client.snapshot().position, 34);
		assert.equal(f.media.metadata, meta);
		assert(f.handlers.has("play"));
		assert.deepEqual(stopped, []);
		f.action("play");
		await settle();
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.el.currentTime, 34);
		f.action("nexttrack");
		await settle();
		assert.equal(f.client.snapshot().id, "B");
	});
for (const order of ["before hide", "after hide", "parked", "internal"])
	test(`Music Stop only: ${order}`, async (t) => {
		const f = await setup(t);
		const events = [];
		f.client.addEventListener("native-stop", (e) => events.push(["off", e.detail.id]));
		f.client.addEventListener("change", (e) => {
			if (!e.detail.id) events.push(["idle"]);
		});
		if (order === "before hide") f.visibility("visible");
		if (order === "parked") {
			f.action("pause");
			await settle();
			paused(f);
		}
		const stale = ["pause", "play", "stop"].map((x) => f.handlers.get(x));
		if (order === "internal") f.client.dispatch({ type: "stop" });
		else f.action("stop");
		if (order === "before hide") f.visibility("hidden");
		await settle();
		assert.deepEqual(events, order === "internal" ? [["idle"]] : [["off", "A"], ["idle"]]);
		assert(f.el.loop && !f.el.paused);
		assert(f.system.attached());
		assert.equal(f.media.metadata, null);
		assert.equal(f.media.position, undefined);
		assert.equal(f.client.snapshot().id, undefined);
		assert.equal(f.client.snapshot().position, 0);
		assert(!f.client.dispatch({ type: "play" }));
		for (const old of stale) old({});
		await settle();
		assert(f.el.loop && !f.el.paused);
		assert.equal(f.log.filter((x) => x === "play").length, 1);
		assert(!f.events.includes("input"));
	});
for (const replace of ["before", "during"])
	test(`native Stop never clears a replacement: ${replace}`, async (t) => {
		const f = await setup(t);
		const stop = f.handlers.get("stop");
		const ids = [];
		f.client.addEventListener("native-stop", ({ detail }) => {
			ids.push(detail.id);
			if (replace === "during") f.action("nexttrack");
		});
		if (replace === "before") f.action("nexttrack");
		stop({});
		await settle();
		assert.deepEqual(ids, replace === "before" ? [] : ["A"]);
		assert.equal(f.client.snapshot().id, "B");
		assert.equal(f.client.snapshot().phase, "playing");
		assert.equal(f.media.metadata.title, "B");
	});
