import assert from "node:assert/strict";
import test from "node:test";
import { route } from "../route.ts";
import { setup } from "./driver-fixture.mjs";

for (const event of [
	"connected",
	"denied",
	"permission",
	"removed",
	"session",
	"other",
	"pause",
	"native",
	"stopped",
	"next",
	"paused",
	"rate",
	"ended",
	"seek",
	"failed",
]) {
	test(`network hold: ${event}`, async (t) => {
		const f = setup();
		navigator.mediaSession = f.media;
		t.after(() => f.grant.abort());
		let allowed = true;
		const current = {
			id: "a",
			title: "a",
			size: 8,
			mime: "audio/flac",
			read: async () => new Uint8Array(8),
			available: () => allowed,
		};
		f.el.playbackRate = 1;
		assert(f.client.dispatch({ type: "play", selection: { current, next: { ...current, id: "b" } } }));
		await Promise.resolve();
		f.seek(34);
		if (event === "paused") f.action("pause");
		if (event === "failed") f.el.paused = true;
		if (event === "rate")
			Object.defineProperty(f.el, "playbackRate", {
				get() {
					return 1;
				},
				set() {
					throw Error("unsupported");
				},
			});
		assert(f.quarantine(true));
		if (!["rate", "paused", "failed"].includes(event)) {
			assert.equal(f.el.playbackRate, 0);
			assert.equal(f.client.snapshot().reason, "network");
			assert.equal(f.media.position, undefined);
			assert(f.handlers.has("pause"));
			f.client.continueAfterGap("a");
			assert.equal(f.el.playbackRate, 0);
		}
		switch (event) {
			case "permission":
				allowed = false;
				break;
			case "other":
				f.media.metadata = null;
				break;
			case "pause":
				f.action("pause");
				break;
			case "stopped":
				f.action("stop");
				break;
			case "next":
				f.action("nexttrack");
				break;
			case "session":
				f.transition("interrupted", f.session);
				f.transition("active", f.session);
				break;
			case "native":
				f.el.pause();
				f.el.dispatchEvent(new Event("pause"));
				break;
			case "removed":
				f.grant.abort();
				break;
			case "denied":
				f.media.playbackState = "paused";
				break;
			case "seek":
				f.el.dispatchEvent(new Event("seeking"));
				break;
			case "ended":
				f.el.ended = true;
				f.el.dispatchEvent(new Event("ended"));
				break;
		}
		f.quarantine(false);
		f.client.continueAfterGap("b");
		if (event === "connected") assert.equal(f.el.playbackRate, 0);
		f.client.continueAfterGap("a");
		f.client.continueAfterGap("a");
		assert.equal(f.el.playbackRate, 1);
		assert.equal(f.el.paused, event !== "connected");
		assert.notEqual(f.client.snapshot().reason, "network");
		assert.equal(f.log.filter((x) => x === "play").length, 1);
		if (event === "connected") {
			assert.equal(f.media.position.position, 34);
			f.el.ended = true;
			f.el.dispatchEvent(new Event("ended"));
			await Promise.resolve();
			assert.equal(f.client.snapshot().id, "b");
			assert.equal(f.client.snapshot().phase, "playing");
		}
	});
}

test("a Music-only connection hold disconnects previews and retires delayed loads and decodes", async (t) => {
	const f = setup();
	t.after(() => f.grant.abort());
	window.top = window;
	document.body = {};
	document.defaultView = f.el.ownerDocument.defaultView;
	document.createElement = () => f.el;
	f.el.ownerDocument = document;
	f.el.playbackRate = 1;
	const fetch = Promise.withResolvers(),
		decode = Promise.withResolvers();
	const samples = [];
	AudioContext.prototype.decodeAudioData = (bytes) => (bytes.byteLength === 1 ? decode.promise : Promise.resolve({}));
	AudioContext.prototype.createBufferSource = () => ({
		connect() {},
		disconnect() {
			this.off = true;
		},
		start() {
			samples.push(this);
		},
	});
	const provider = {},
		client = {},
		pair = route(provider, client, () => true);
	t.after(() => pair.close());
	const driver = pair.client.driver(client, f.grant.signal);
	driver.dispatch(f.settings);
	const current = {
		id: "x",
		title: "x",
		size: 8,
		mime: "audio/wav",
		available: () => true,
		blob: () => new Blob([new Uint8Array(8)]),
		read: async () => new Uint8Array(8),
	};
	assert(driver.dispatch({ type: "play", selection: { current } }));
	await Promise.resolve();
	const preview = (bytes) => pair.provider.provider(provider).preview(f.grant.signal, Promise.resolve(bytes));
	const running = preview(new ArrayBuffer(2)),
		loading = preview(fetch.promise),
		decoding = preview(new ArrayBuffer(1));
	await new Promise((r) => setImmediate(r));
	assert.equal(samples.length, 1);
	assert(pair.hold());
	await running;
	assert(samples[0].off);
	fetch.resolve(new ArrayBuffer(2));
	await assert.rejects(loading, { name: "AbortError" });
	await pair.reconnect(async () => true);
	decode.resolve({});
	await assert.rejects(decoding, { name: "AbortError" });
	assert.equal(samples.length, 1);
	const fresh = preview(new ArrayBuffer(2));
	await new Promise((r) => setImmediate(r));
	assert.equal(samples.length, 2);
	samples[1].onended();
	await fresh;
});

for (const order of ["music-first", "route-first", "denied", "cancel"])
	test(`playlist demand waits for both Music and route checks: ${order}`, async (t) => {
		const f = setup();
		t.after(() => f.grant.abort());
		const demand = [];
		let granted = true;
		const current = {
			id: "a",
			title: "a",
			size: 8,
			mime: "audio/flac",
			read: async () => new Uint8Array(8),
			available: () => granted,
		};
		f.frame.queue = {
			select() {},
			playing() {},
			level() {},
			voice() {},
			addEventListener() {},
			quarantine(held) {
				if (!held && !f.el.paused) demand.push([granted, f.el.playbackRate]);
			},
		};
		f.el.playbackRate = 1;
		assert(f.client.dispatch({ type: "play", selection: { current } }));
		await Promise.resolve();
		assert(f.quarantine(true));
		granted = false;
		if (order === "music-first") {
			granted = true;
			f.client.continueAfterGap("a");
		}
		assert(f.quarantine(false));
		await Promise.resolve();
		assert.deepEqual(demand, []);
		if (order === "cancel") f.action("pause");
		granted = order !== "denied";
		f.client.continueAfterGap("a");
		assert.deepEqual(demand, order === "denied" || order === "cancel" ? [] : [[true, 1]]);
	});
