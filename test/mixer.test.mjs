import assert from "node:assert/strict";
import test from "node:test";
import { createHost } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { AudioClients, AudioReady } from "../contract.web.ts";
import { PlaybackClients } from "../mixer.web.ts";
import { createPlaybackParticipants, trustedClients } from "../participants.ts";
import audio, { playbackFacet } from "../web.ts";

function setup(t) {
	const nav = {
		userActivation: { isActive: true },
		mediaSession: { playbackState: "none" },
		audioSession: Object.assign(new EventTarget(), { state: "active", type: "play-and-record" }),
	};
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
	for (const [key, value] of Object.entries({ window: new EventTarget(), navigator: nav, document: doc })) {
		const old = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { value, configurable: true });
		t.after(() => (old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key)));
	}
	const events = [];
	const nodes = [];
	const context = Object.assign(new EventTarget(), {
		sampleRate: 48000,
		currentTime: 0,
		state: "running",
		destination: {},
		createGain() {
			return {
				connect() {},
				disconnect() {},
				gain: { setValueAtTime: (v, time) => events.push(["gain", v, time]) },
			};
		},
		createBuffer(ch, n) {
			const planes = Array.from({ length: ch }, () => new Float32Array(n));
			return { duration: n / 48000, getChannelData: (i) => planes[i] };
		},
		createBufferSource() {
			const node = {
				onended: null,
				connect() {},
				disconnect() {
					events.push("disconnect");
				},
				start(at) {
					events.push(["start", at]);
				},
				stop(at) {
					events.push(["stop", at]);
				},
			};
			nodes.push(node);
			return node;
		},
	});
	const client = () => ({
		grant: new AbortController(),
		leases: [],
		ends: [],
		permission() {
			return this.grant.signal;
		},
		ready(l) {
			this.leases.push(l);
		},
		closed(l) {
			this.ends.push(l);
		},
	});
	const a = client(),
		b = client(),
		list = [a, b],
		pool = createPlaybackParticipants(() => list);
	t.after(() => pool.dispose());
	return {
		nav,
		doc,
		context,
		events,
		nodes,
		a,
		b,
		list,
		pool,
		begin() {
			const h = pool.begin();
			h?.attach(context);
			return h;
		},
	};
}
const make = (l) => l.source([new Float32Array(4096)], 48000);

test("actual Chord registry: empty default grants, duplicate and alias denied, two authorized clients + legacy Music coexist", async (t) => {
	const s = setup(t),
		host = createHost({ readyTimeout: 2000 });
	const participant = plugin("badlogic.voice").registry("output-participant", { version: 1 });
	const voice = {
		name: "badlogic.voice",
		facet: defineFacet((h) =>
			h.serve(participant, { compose: (rows) => rows.find((x) => x.plugin === "anulman.audio")?.value }),
		),
	};
	let music;
	const legacy = {
		name: "anulman.music",
		facet: defineFacet((_, self) =>
			self.contribute(AudioClients, {
				prepare: () => true,
				ready: (l) => {
					music = l;
				},
				closed() {},
			}),
		),
	};
	const peer = (name, value) => ({ name, facet: defineFacet((_, self) => self.contribute(PlaybackClients, value)) });
	const peers = [peer("local.alpha", s.a), peer("local.beta", s.b), peer("local.alpha.copy", {})];
	const load = (facet) => [{ name: "anulman.audio", facet }, voice, legacy, ...peers];
	try {
		await host.load(load(audio), ctx);
		const clients = await host.registry(PlaybackClients, ctx);
		assert.deepEqual(clients.value, []);
		await host.reload(load(playbackFacet(["local.alpha", "local.beta"])), ctx);
		assert.deepEqual(clients.value, [s.a, s.b]);
		await host.registry(AudioReady, ctx);
		const selected = await host.registry(participant, ctx);
		await new Promise((r) => setImmediate(r));
		const h = selected.value.begin();
		assert(h);
		h.attach(s.context);
		assert(h.attached());
		assert(music);
		assert.equal(s.a.leases.length, 1);
		assert.equal(s.b.leases.length, 1);
		const a = make(s.a.leases[0]),
			b = make(s.b.leases[0]);
		s.a.grant.abort();
		assert(!a.active && b.active && h.attached());
		h.cancel();
		assert(!b.active);
		assert.equal(s.b.ends.length, 1);
	} finally {
		await host.close(ctx);
	}
	assert.deepEqual(
		trustedClients(
			[
				{ plugin: "x", value: s.a },
				{ plugin: "x", value: s.b },
				{ plugin: "y", type: "alias", value: s.a },
			],
			["x", "y"],
		),
		[],
	);
});

test("opaque isolated leases, one-shot scheduled starts, ordered gain, stale cut and natural completion", (t) => {
	const s = setup(t);
	s.begin();
	const [a] = s.a.leases,
		[b] = s.b.leases;
	assert.notEqual(a, b);
	assert(Object.isFrozen(a));
	assert.deepEqual(Object.keys(a).sort(), ["at", "now", "rate", "revoke", "source"]);
	const data = new Float32Array(4096).fill(0.5),
		track = a.source([data], 48000),
		second = make(b);
	data.fill(0);

	assert(Object.isFrozen(track));
	const at = a.at(480),
		until = a.at(960);
	assert(Object.isFrozen(at));
	assert(!track.start({ ...at }));
	assert(!track.start(b.at(480)));
	assert(!track.start(a.now()));
	assert(!track.start(at, a.at(9000)));
	assert(!track.gain(2));
	assert(!track.gain(0.5, b.at(480)));
	assert(track.gain(0.5, at));
	assert(!track.gain(0.3, a.at(300)));
	assert(track.start(at, until));
	assert.equal(s.nodes[0].buffer.getChannelData(0)[0], 0.5);
	assert(!track.start(at));
	assert.deepEqual(s.events, [
		["gain", 0.5, 0.01],
		["start", 0.01],
		["stop", 0.02],
	]);
	const stale = s.nodes[0].onended;
	track.cut();
	track.cut();
	stale();
	assert(!track.active && !track.gain(1) && second.active);
	assert(!a.at(-1) && !a.at(256000) && !a.at(0.2));
	assert(second.start(b.at(512)));
	s.nodes[1].onended();
	assert(!second.active);
	assert(make(a).active);
});

test("bounds on channels, finite PCM, rate, automation and source slots; no raw node or stream accepted", (t) => {
	const s = setup(t);
	s.begin();
	const [l] = s.a.leases,
		plane = new Float32Array(4);
	for (const planes of [
		s.context,
		{},
		[],
		[{}],
		[new Float32Array(0)],
		[plane, plane, plane],
		[plane, new Float32Array(3)],
		[new Float32Array([NaN])],
		[new Float32Array([1.2])],
		[new Float32Array(192001)],
	])
		assert.equal(l.source(planes, 48000), undefined);
	assert(!l.source([plane], 44100));
	const a = make(l);
	for (let i = 0; i < 64; i++) assert(a.gain(0.2));
	assert(!a.gain(0));
	for (let i = 0; i < 3; i++) assert(make(l));
	assert(!make(l));
	assert(make(s.b.leases[0]));
	a.cut();
	assert(make(l));
});
for (const mode of [
	"abort",
	"pagehide",
	"call",
	"pause",
	"suspend",
	"context-close",
	"client-removed",
	"rotation",
	"stop",
	"exception",
])
	test(`mixer revoke: ${mode}`, (t) => {
		const s = setup(t);
		if (mode === "exception")
			s.a.closed = () => {
				throw Error("synthetic");
			};
		const h = s.begin();
		const [l] = s.a.leases,
			track = make(l);
		assert(track.start(l.at(300)));
		if (mode === "abort" || mode === "exception") s.a.grant.abort();
		if (mode === "pagehide") window.dispatchEvent(new Event("pagehide"));
		if (mode === "call") {
			s.nav.audioSession.state = "interrupted";
			s.nav.audioSession.dispatchEvent(new Event("statechange"));
		}
		if (mode === "pause") {
			s.nav.mediaSession.playbackState = "paused";
			assert(!track.gain(0.5));
		}
		if (mode === "suspend" || mode === "context-close") {
			s.context.state = mode === "suspend" ? "suspended" : "closed";
			s.context.dispatchEvent(new Event("statechange"));
		}
		if (mode === "client-removed") {
			s.list.shift();
			s.pool.changed();
		}
		if (mode === "rotation") {
			s.a.grant = new AbortController();
			s.pool.changed();
		}
		if (mode === "stop") h.cancel();
		assert(!track.active);
		assert(!l.now());
		assert(!make(l));
		l.revoke();
		if (mode !== "exception") assert.deepEqual(s.a.ends, [l]);
	});
test("pending grants: visible user activation, unchanged permission, expiry, no admission after hide", (t) => {
	const s = setup(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	s.nav.userActivation.isActive = false;
	assert(!s.pool.begin());
	s.nav.userActivation.isActive = true;
	const h = s.pool.begin();
	t.mock.timers.tick(10000);
	h.attach(s.context);
	assert(!s.a.leases.length);
	const h2 = s.pool.begin();
	s.doc.visibilityState = "hidden";
	s.doc.dispatchEvent(new Event("visibilitychange"));
	s.doc.visibilityState = "visible";
	h2.attach(s.context);
	assert(!s.a.leases.length);
	const h3 = s.pool.begin();
	s.a.grant.abort();
	h3.attach(s.context);
	assert(!s.a.leases.length);
	assert.equal(s.b.leases.length, 1);
	s.doc.visibilityState = "hidden";
	assert(!make(s.b.leases[0]));
});
