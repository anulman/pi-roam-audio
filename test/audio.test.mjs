import assert from "node:assert/strict";
import test from "node:test";
import { createCoordinator } from "../coordinator.ts";

function setup(t) {
	t.after(() => c.dispose());
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
	const nav = {
		userActivation: { isActive: true },
		audioSession: Object.freeze({ type: "play-and-record", state: "active" }),
	};
	for (const [key, value] of Object.entries({ window: new EventTarget(), document: doc, navigator: nav })) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { configurable: true, value });
		t.after(() =>
			previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key),
		);
	}
	const log = [],
		pcm = { duration: 5, length: 240000, numberOfChannels: 2 };
	let client, output, source;
	const context = Object.assign(new EventTarget(), {
		state: "running",
		sampleRate: 48000,
		currentTime: 0,
		destination: {},
		async decodeAudioData() {
			return pcm;
		},
		createGain() {
			return {
				gain: {
					setTargetAtTime(value) {
						log.push(value);
					},
				},
				connect() {},
				disconnect() {},
			};
		},
		createBufferSource() {
			source = {
				connect() {},
				disconnect() {},
				start() {
					log.push("start");
				},
				stop() {
					log.push("stop");
				},
			};
			return source;
		},
	});
	client = {
		prepare: () => "one",
		gesture() {
			log.push("tap");
			return () => log.push("cancel");
		},
		ready(o) {
			log.push("ready");
			output = o;
		},
		closed() {
			log.push("closed");
		},
	};
	const c = createCoordinator(() => client);
	const start = () => {
		const h = c.begin();
		h?.attach(context);
		return h;
	};
	return {
		client,
		context,
		nav,
		c,
		start,
		log,
		pcm,
		get output() {
			return output;
		},
		get source() {
			return source;
		},
		remove() {
			client = undefined;
			c.changed();
		},
		state(value) {
			context.state = value;
			context.dispatchEvent(new Event("statechange"));
		},
		visible(value) {
			doc.visibilityState = value ? "visible" : "hidden";
			doc.dispatchEvent(new Event("visibilitychange"));
		},
		decode(signal = new AbortController().signal) {
			return output.decode(new ArrayBuffer(1), signal);
		},
	};
}
test("trusted visible opt-in and stable generation required; bounded permission wait", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const s = setup(t);
	s.nav.userActivation.isActive = false;
	assert(!s.c.begin());
	s.nav.userActivation.isActive = true;
	s.visible(false);
	assert(!s.c.begin());
	s.visible(true);
	const h = s.c.begin();
	assert(!s.c.begin());
	t.mock.timers.tick(10000);
	h.attach(s.context);
	assert.deepEqual(s.log, ["tap", "cancel"]);
	const h2 = s.c.begin();
	s.client.prepare = () => "new";
	h2.attach(s.context);
	assert(!s.output);
	s.client.prepare = () => false;
	assert(!s.c.begin());
	s.client.prepare = () => {
		throw Error();
	};
	assert(!s.c.begin());
	s.client.prepare = () => true;
	s.client.ready = () => {
		throw Error();
	};
	s.start();
	assert.deepEqual(s.log.slice(-2), ["closed", "cancel"]);
	s.c.dispose();
	assert(!s.c.begin());
});
test("no graph exposed, gain only, pause, resume, revoke once and reject stale callbacks", async (t) => {
	const s = setup(t);
	const h = s.start();
	const o = s.output;
	assert.deepEqual(Object.keys(o).sort(), [
		"available",
		"decode",
		"epoch",
		"native",
		"requestStart",
		"requestSwitch",
		"revoke",
		"sampleRate",
		"startupEpoch",
		"stream",
		"usePrepared",
	]);
	const a = await s.decode();
	await assert.rejects(s.decode());
	assert(!a.play(NaN));
	assert(!a.play(5));
	assert(
		a.play(
			0,
			() => s.log.push("ended"),
			() => s.log.push("lost"),
		),
	);
	const late = s.source.onended;
	a.quiet(true);
	s.context.currentTime = 2;
	a.pause();
	assert.equal(a.position(), 2);
	assert(
		a.play(
			2,
			() => s.log.push("ended"),
			() => s.log.push("lost"),
		),
	);
	late();
	s.remove();
	h.cancel();
	o.revoke();
	assert(!a.play(1));
	assert(!o.available);
	assert.deepEqual(s.log, ["tap", "ready", "start", 0.2, "stop", "start", "stop", "lost", "closed"]);
});
test("stale or over-budget decode cannot start", async (t) => {
	const s = setup(t);
	s.start();
	await assert.rejects(s.output.decode(new ArrayBuffer(0), new AbortController().signal));
	s.pcm.numberOfChannels = 3;
	await assert.rejects(s.decode());
	s.pcm.numberOfChannels = 2;
	const a = new AbortController();
	const pending = s.decode(a.signal);
	a.abort();
	await assert.rejects(pending);
	const work = s.decode();
	await assert.rejects(s.decode());
	(await work).dispose();
	const late = s.decode();
	s.visible(false);
	s.visible(true);
	await assert.rejects(late);
	const stopped = s.decode();
	s.c.dispose();
	await assert.rejects(stopped);
});
for (const mode of ["passive", "drift", "tap", "interrupt", "timeout", "close", "leave", "abort", "ended"])
	test(mode, async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		const s = setup(t);
		const h = s.start();
		const ac = new AbortController();
		const a = await s.decode(ac.signal);
		const events = [];
		assert(
			a.play(
				0,
				() => events.push("end"),
				(r) => events.push(r),
				(v) => events.push(v),
			),
		);
		s.visible(false);
		s.state("suspended");
		assert.equal(h.beforeResume(false), false);
		assert.deepEqual(events, [true]);
		s.visible(true);
		if (mode === "passive") s.state("running");
		if (mode === "drift") {
			s.context.currentTime = 1;
			s.state("running");
		}
		if (mode === "tap") assert(h.beforeResume(true));
		if (mode === "interrupt") {
			s.state("interrupted");
			assert(!h.beforeResume(true));
		}
		if (mode === "timeout") t.mock.timers.tick(12001);
		if (mode === "close") s.state("closed");
		if (mode === "leave") window.dispatchEvent(new Event("pagehide"));
		if (mode === "abort") ac.abort();
		if (mode === "ended") s.source.onended();
		assert.deepEqual(
			events,
			mode === "abort"
				? [true]
				: [
						true,
						{
							passive: false,
							drift: "drift",
							tap: "interrupted",
							interrupt: "interrupted",
							timeout: "timeout",
							close: "closed",
							leave: "closed",
							ended: "ended",
						}[mode],
					],
		);
		assert.equal(s.log.filter((e) => e === "start").length, 1);
	});

test("shared seek keeps gain and fractional clock, ignores stale ends and never sets MediaSession", async (t) => {
	const s = setup(t);
	s.nav.mediaSession = Object.freeze({ playbackState: "paused" });
	s.pcm.duration = 5.0625;
	s.pcm.length = 243000;
	const lease = s.start();
	const a = await s.decode();
	assert.equal(a.duration, 5.0625);
	const ends = [];
	const at = (offset) =>
		assert(
			a.play(
				offset,
				() => ends.push(offset),
				() => assert.fail("unexpected loss"),
			),
		);
	a.quiet(true);
	at(0.25);
	s.context.currentTime = 1.125;
	assert.equal(a.position(), 1.375);
	const late = s.source.onended;
	a.pause();
	s.context.currentTime = 9;
	assert.equal(a.position(), 1.375);
	at(a.position());
	late();
	for (let i = 0; i < 64; i++) {
		const old = s.source.onended;
		a.pause();
		const offset = (i % 5) + 0.25;
		at(offset);
		old();
		assert.equal(a.position(), offset);
	}
	assert.deepEqual(ends, []);
	assert.deepEqual(
		s.log.filter((x) => typeof x === "number"),
		[0.2],
	);
	a.quiet(false);
	const final = s.source.onended;
	s.context.currentTime += 9;
	assert.equal(a.position(), a.duration);
	final();
	final();
	assert.deepEqual(ends, [3.25]);
	assert(!a.play(a.duration));
	assert(!a.play(-1));
	lease.cancel();
	assert(!a.play(0));
	assert.equal(s.nav.mediaSession.playbackState, "paused");
});
for (const mode of [
	"hide",
	"return",
	"before",
	"late",
	"over",
	"inactive",
	"auto",
	"mute",
	"call",
	"changed",
	"paused",
	"primer",
	"drift",
	"expired",
	"pause",
	"tap",
	"ended",
	"close",
	"remove",
	"talk",
	"hidden-return",
])
	test(`passive interruption: ${mode}`, async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
		const s = setup(t);
		const session = Object.assign(new EventTarget(), { type: "play-and-record", state: "active" });
		s.nav.audioSession = session;
		s.nav.mediaSession = { playbackState: mode === "primer" ? "paused" : "none" };
		const h = s.start();
		const a = await s.decode();
		const events = [];
		assert(
			a.play(
				0,
				() => events.push("end"),
				(r) => events.push(r),
				(v) => events.push(v),
			),
		);
		if (mode === "before") s.state("interrupted");
		s.visible(false);
		t.mock.timers.tick(mode === "late" ? 1001 : 5);
		if (mode === "return" || mode === "over") {
			s.visible(true);
			t.mock.timers.tick(mode === "return" ? 150 : 151);
		}
		if (mode === "inactive") session.state = "inactive";
		if (mode === "auto") session.type = "auto";
		if (mode === "call") session.state = "interrupted";
		if (mode === "paused") s.nav.mediaSession.playbackState = "paused";
		s.state("interrupted");
		if (["before", "late", "inactive", "auto", "call", "primer", "paused", "over"].includes(mode)) {
			assert.deepEqual(events, ["interrupted"]);
			return;
		}
		assert.deepEqual(events, [true]);
		assert(!h.beforeResume(false));
		if (mode === "mute") session.type = "auto";
		if (mode === "changed") {
			session.state = "interrupted";
			session.dispatchEvent(new Event("statechange"));
			session.state = "active";
		}
		if (mode === "drift") s.context.currentTime = 0.26;
		if (mode === "expired") t.mock.timers.tick(12000);
		if (mode === "pause") s.nav.mediaSession.playbackState = "paused";
		if (mode === "talk") a.pause();
		if (mode === "ended") s.source.onended();
		if (mode === "tap") assert(!h.beforeResume(true));
		if (mode === "close") s.state("closed");
		if (mode === "remove") s.remove();
		if (mode !== "hidden-return") s.visible(true);
		s.state("running");
		assert.equal(s.log.filter((x) => x === "start").length, 1);
		if (["return", "hide", "hidden-return"].includes(mode)) {
			assert.deepEqual(events, [true, false]);
			assert.equal(s.log.includes("stop"), false);
		} else if (mode === "talk") assert.deepEqual(events, [true]);
		else
			assert.deepEqual(events, [
				true,
				{ ended: "ended", drift: "drift", expired: "timeout", close: "closed", remove: "closed" }[mode] ??
					"interrupted",
			]);
	});
for (const reason of ["provider", "client", "dispose", "replace", "close", "pagehide"])
	test(`attached signal ends synchronously on ${reason}`, async (t) => {
		const s = setup(t);
		const h = s.c.begin();
		assert.equal(h.attached(), undefined);
		h.attach(s.context);
		const signal = h.attached();
		assert(signal instanceof AbortSignal);
		assert(!signal.aborted);
		assert.equal(h.attached(), signal);
		assert(!("signal" in s.output));
		const track = await s.decode();
		const events = [];
		signal.addEventListener("abort", () => events.push("abort"));
		assert(
			track.play(
				0,
				() => events.push("ended"),
				() => events.push("lost"),
			),
		);
		s.visible(false);
		s.state("interrupted");
		assert.equal(h.attached(), signal);
		assert(!signal.aborted);
		if (reason === "provider") h.cancel();
		if (reason === "client") s.output.revoke();
		if (reason === "dispose") s.c.dispose();
		if (reason === "replace") s.remove();
		if (reason === "close") s.state("closed");
		if (reason === "pagehide") window.dispatchEvent(new Event("pagehide"));
		assert(signal.aborted);
		assert.equal(h.attached(), undefined);
		assert(!s.output.available);
		h.cancel();
		s.output.revoke();
		assert.deepEqual(events, ["abort", "lost"]);
	});
test("no signal for stale or rejected offers; old cancellation cannot abort replacement", (t) => {
	const s = setup(t);
	const accept = s.client.ready;
	for (const mode of ["decline", "throw", "stale"]) {
		const h = s.c.begin();
		let during = "not-called";
		s.client.ready = (o) => {
			during = h.attached();
			if (mode === "throw") throw Error();
			o.revoke();
		};
		if (mode === "stale") h.cancel();
		h.attach(s.context);
		assert.equal(h.attached(), undefined);
		assert.equal(during, mode === "stale" ? "not-called" : undefined);
	}
	s.client.ready = accept;
	const first = s.start(),
		signal = first.attached(),
		old = s.output;
	old.revoke();
	const second = s.start();
	old.revoke();
	first.cancel();
	assert(signal.aborted);
	assert(!second.attached().aborted);
	assert.notEqual(second.attached(), signal);
});
for (const mode of [
	"resume",
	"revoke",
	"missing",
	"stale",
	"throw",
	"replacement",
	"external",
	"pause",
	"call",
	"timeout",
	"tap",
	"drift",
	"late",
	"remove",
	"stop",
])
	test(`owned playback: ${mode}`, async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
		const s = setup(t);
		const session = Object.assign(new EventTarget(), { type: "playback", state: "active" });
		s.nav.audioSession = session;
		const h = s.c.begin();
		let owner = new AbortController();
		h.attach(
			s.context,
			mode === "missing"
				? undefined
				: () => {
						if (mode === "throw") throw Error();
						return owner.signal;
					},
		);
		const a = await s.decode(),
			events = [];
		assert(
			a.play(
				0,
				() => events.push("end"),
				(r) => events.push(r),
				(v) => events.push(v),
			),
		);
		const source = s.source;
		if (mode === "stale") owner.abort();
		s.visible(false);
		t.mock.timers.tick(mode === "late" ? 1001 : 50);
		s.state("interrupted");
		if (["missing", "stale", "throw", "late"].includes(mode)) {
			assert.deepEqual(events, ["interrupted"]);
			return;
		}
		assert.deepEqual(events, [true]);
		assert(!h.beforeResume(false));
		if (mode === "revoke") {
			owner.abort();
			assert.deepEqual(events, [true, "interrupted"]);
		}
		if (mode === "replacement") owner = new AbortController();
		if (mode === "external") session.type = "play-and-record";
		if (mode === "call") {
			session.state = "interrupted";
			session.dispatchEvent(new Event("statechange"));
			session.state = "active";
		}
		if (mode === "pause") s.nav.mediaSession = { playbackState: "paused" };
		if (mode === "timeout") t.mock.timers.tick(11950);
		if (mode === "tap") assert(!h.beforeResume(true));
		if (mode === "drift") s.context.currentTime = 0.26;
		if (mode === "remove") s.remove();
		if (mode === "stop") a.pause();
		s.state("running");
		assert.equal(s.source, source);
		assert.equal(s.log.filter((x) => x === "start").length, 1);
		if (mode === "resume") {
			assert.deepEqual(events, [true, false]);
			assert(!s.log.includes("stop"));
		} else if (mode === "stop") assert.deepEqual(events, [true]);
		else
			assert.deepEqual(events, [
				true,
				mode === "remove" ? "closed" : mode === "timeout" || mode === "drift" ? mode : "interrupted",
			]);
	});

function hidden(t) {
	const s = setup(t);
	s.start();
	s.visible(false);
	const ctl = new AbortController();
	const output = s.output;
	return {
		...s,
		output,
		ctl,
		issue: (proof) => output.requestStart(ctl.signal, proof),
		decodeToken: (token) => output.decode(new ArrayBuffer(1), ctl.signal, token),
		prepared: (token) => output.usePrepared(ctl.signal, token),
	};
}
test("hidden request is one play of its own decode, never a change to ordinary readiness", async (t) => {
	const s = hidden(t);
	assert(!s.output.available);
	await assert.rejects(s.decode());
	const token = s.issue();
	assert(Object.isFrozen(token));
	await assert.rejects(s.output.decode(new ArrayBuffer(1), new AbortController().signal, token));
	const track = await s.decodeToken(token);
	assert(!s.prepared(token));
	assert(!token.finish());
	const play = (permit) =>
		track.play(
			0,
			() => {},
			() => {},
			undefined,
			permit,
		);
	assert(!play());
	assert(!play({ ...token }));
	assert(play(token));
	assert(!token.signal.aborted);
	track.pause();
	assert(!play(token));
	assert(!play());
	s.visible(true);
	assert(play());
	s.ctl.abort();
	assert.deepEqual(s.log, ["tap", "ready", "start", "stop", "start", "stop"]);
});
for (const reason of ["hide", "replace", "suspend", "interrupt", "revoke", "permission", "timeout", "abort", "pause"])
	test(`hidden ${reason} cancels both in-flight decode and late prepared completion`, async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
		for (const html of [false, true]) {
			const s = hidden(t);
			const session = Object.assign(new EventTarget(), { type: "play-and-record", state: "active" });
			s.nav.audioSession = session;
			s.nav.mediaSession = { playbackState: "none" };
			const token = s.issue();
			const job = html ? s.prepared(token) : s.decodeToken(token);
			if (html) assert(job);
			switch (reason) {
				case "hide":
					s.visible(true);
					s.visible(false);
					break;
				case "replace":
					s.issue();
					break;
				case "suspend":
					s.state("suspended");
					s.state("running");
					break;
				case "interrupt":
					session.state = "interrupted";
					session.dispatchEvent(new Event("statechange"));
					session.state = "active";
					break;
				case "revoke":
					s.output.revoke();
					break;
				case "permission":
					s.remove();
					break;
				case "timeout":
					t.mock.timers.tick(10000);
					break;
				case "abort":
					s.ctl.abort();
					break;
				case "pause":
					s.nav.mediaSession.playbackState = "paused";
					break;
			}
			if (html) assert(!token.finish());
			else await assert.rejects(job);
			assert(token.signal.aborted);
			assert(!s.log.includes("start"));
			s.c.dispose();
		}
	});
test("prepared requires unspent authority; only EncodingError can change routes after decode", async (t) => {
	const s = hidden(t);
	for (const name of ["QuotaExceededError", "EncodingError"]) {
		s.context.decodeAudioData = async () => {
			throw new DOMException("test", name);
		};
		const token = s.issue();
		await assert.rejects(s.decodeToken(token));
		assert.equal(s.prepared(token), name === "EncodingError");
		assert(!s.prepared(token));
		assert.equal(token.finish(), name === "EncodingError");
		assert(!token.finish());
		assert.equal(token.signal.aborted, name !== "EncodingError");
	}
});
test("stale paused needs affirmative primer evidence; fresh pause and inactive routes deny", async (t) => {
	const s = hidden(t);
	s.nav.mediaSession = { playbackState: "paused" };
	assert(!s.issue());
	const token = s.issue(true);
	s.nav.mediaSession.playbackState = "playing";
	const track = await s.decodeToken(token);
	s.nav.mediaSession.playbackState = "paused";
	assert(
		!track.play(
			0,
			() => {},
			() => {},
			undefined,
			token,
		),
	);
	track.dispose();
	for (const state of ["inactive", "interrupted", undefined]) {
		s.nav.audioSession = { type: "play-and-record", state };
		assert(!s.issue(true));
	}
	s.nav.audioSession = { type: "playback", state: "active" };
	assert(!s.issue(true));
	s.nav.audioSession = { type: "play-and-record" };
	const prepared = s.issue(true);
	assert(s.prepared(prepared));
	assert(prepared.finish());
});
