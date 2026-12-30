import assert from "node:assert/strict";
import test from "node:test";
import { position, SessionPool } from "../session-clock.ts";
import { setup } from "./driver-fixture.mjs";

const rights = { guard: "member", manage: true };
function queue(duration = 1000) {
	const tracks = [
		{ key: "a", duration },
		{ key: "b", duration: 2000 },
	];
	let i = 0;
	return {
		speed: { min: 0.5, max: 2 },
		current: () => tracks[i],
		next() {
			if (!tracks[i + 1]) return false;
			i++;
			return true;
		},
		duration(ms) {
			tracks[i].duration = ms;
		},
	};
}

test("two queue providers compete for one session only while listeners hold it", () => {
	const pool = new SessionPool(),
		a = pool.open("one", queue()),
		b = pool.open("one", queue()),
		other = pool.open("other", queue());
	const p = a.open(),
		q = b.open();
	assert(a.report(p, { op: "join" }, 10, rights));
	assert(other.report(other.open(), { op: "join" }, 10, rights));
	assert(!b.report(q, { op: "join" }, 10, rights));
	assert(a.report(p, { op: "ready" }, 20, rights));
	a.close(p, 40);
	assert(!p.lease);
	assert.equal(a.view(p).pos, 20);
	assert(b.report(q, { op: "join" }, 40, rights));
	assert(!a.report(p, { op: "join" }, 40, rights));
	b.dispose();
	assert(!q.lease);
	assert(!b.report(q, { op: "ready" }, 45, rights));
	assert(a.report(a.open(), { op: "join" }, 45, rights));
});
test("verified listeners drive speed, freezes, and exactly one timed transition", () => {
	const provider = queue(),
		a = new SessionPool().open("one", provider),
		p = a.open(),
		q = a.open();
	const report = (page, op, t) => assert(a.report(page, { op }, t, rights));
	report(p, "join", 10);
	report(q, "join", 15);
	assert.equal(a.delay(50), undefined);
	report(p, "ready", 50);
	report(q, "ready", 80);
	report(p, "stall", 100);
	assert.equal(position(a.view(p), 1000, 150), 100);
	assert(a.shared({ op: "rate", rate: 2 }, 150));
	assert.equal(a.delay(200), 400);
	report(q, "stall", 200);
	assert.equal(position(a.view(p), 1000, 600), 200);
	report(p, "ready", 600);
	report(q, "ready", 650);
	assert(!a.advance(999));
	assert(a.advance(1000));
	assert(!a.advance(1000));
	assert.equal(provider.current().key, "b");
	assert.equal(a.view(q).playing, 0);
	assert.equal(a.view(q).joined, 2);
	assert.equal(a.view(q).rate, 2);
	report(p, "ready", 1100);
	assert(!a.shared({ op: "reset" }, 1200));
	assert(a.advance(2100));
	assert.equal(a.view(p).joined, 0);
	assert.equal(a.view(p).pos, 2000);
	assert(!a.report(p, { op: "join" }, 2110, rights));
	assert(a.shared({ op: "reset" }, 2110));
	assert.equal(a.view(q).pos, 0);
});
test("only a manager can supply missing duration or advance an untimed source", () => {
	const a = new SessionPool().open("one", queue(0)),
		p = a.open();
	const viewer = { ...rights, manage: false };
	assert(a.report(p, { op: "join" }, 0, viewer));
	assert(a.report(p, { op: "ready", duration: 1 }, 0, viewer));
	assert(!a.advance(500));
	assert(!a.report(p, { op: "ended" }, 500, viewer));
	assert(a.report(p, { op: "ended" }, 500, rights));
	assert(!a.report(p, { op: "ended" }, 500, rights));
});
function bind(client, listener, provider, leave) {
	return {
		start() {
			const current = {
				id: provider.current().key,
				title: "test",
				size: 42,
				mime: "audio/flac",
				available: () => listener.active,
				read: async () => new Uint8Array(42),
			};
			return client.dispatch({ type: "play", selection: { current } });
		},
		leave,
	};
}

for (const first of ["listener", "audio"])
	for (const gap of ["resume", "stop", "guard", "pause", "release", "next"])
		test(`gap ${first} first: ${gap}`, async (t) => {
			const f = setup();
			t.after(() => f.grant.abort());
			navigator.mediaSession = f.media;
			const { client, el } = f;
			client.dispatch({ type: "rate", rate: 1.25 });
			const provider = queue(190000),
				a = new SessionPool().open("one", provider);
			let p = a.open();
			a.shared({ op: "rate", rate: 2 }, 0);
			const view = () => ({ ...a.view(p), ...rights, ...provider.current(), revision: 1 });
			const listener = client.listen(view());
			assert(listener);
			assert(!client.listen(view()));
			const source = bind(client, listener, provider, () => client.dispatch({ type: "stop" }));
			function step(expected) {
				const action = listener.advance(view(), 1, source);
				assert.equal(action?.op, expected);
				if (action) {
					assert(a.report(p, action, 1, rights));
					p.seq++;
				}
			}
			step("join");
			listener.advance(view(), 1, source);
			await Promise.resolve();
			f.seek(0);
			step("ready");
			assert.equal(el.playbackRate, 2);
			if (first === "listener") listener.interrupt();
			assert(f.quarantine(true));
			if (first === "audio") listener.interrupt();
			assert.equal(client.snapshot().phase, "buffering");
			a.close(p, 5);
			p = a.open();
			if (gap === "stop") a.shared({ op: "stop" }, 6);
			if (gap === "pause") f.action("pause");
			if (gap === "next") {
				provider.next();
				a.change(7);
			}
			if (gap === "release") listener.release();
			assert(f.quarantine(false));
			if (gap === "guard") listener.advance({ ...view(), guard: "new" }, 8, source);
			else if (gap === "stop" || gap === "release" || gap === "pause") step();
			else {
				step("join");
				assert.equal(el.playbackRate, 0);
				step(gap === "resume" ? "ready" : undefined);
			}
			await Promise.resolve();
			assert.equal(f.log.filter((x) => x === "play").length, gap === "next" ? 2 : 1);
			if (gap === "resume" || gap === "next") {
				assert.equal(client.snapshot().phase, "playing");
				assert.equal(el.playbackRate, 2);
				listener.release();
			} else assert.notEqual(client.snapshot().phase, "playing");
			assert.equal(client.snapshot().rate, 1.25);
		});

test("retired session clocks never re-enter their provider", () => {
	const room = new SessionPool().open("test", { current: () => assert.fail("retired source touched") });
	room.dispose();
	assert(!room.shared({ op: "stop" }, 1));
	assert(!room.advance(3));
	assert.equal(room.snapshot(4), undefined);
	assert(!room.open().lease);
});

test("a concurrent end report cannot unseat a listener or skip the next selection", async (t) => {
	const f = setup();
	t.after(() => f.grant.abort());
	navigator.mediaSession = f.media;
	const provider = queue(0),
		room = new SessionPool().open("test", provider),
		page = room.open();
	const view = () => ({ ...room.view(page), ...provider.current(), ...rights, revision: 1 });
	const listener = f.client.listen(view());
	const source = bind(f.client, listener, provider, () => assert.fail("unexpected leave"));
	const advance = () => listener.advance(view(), 0, source);
	const accept = (op) => {
		assert(room.report(page, { op }, 0, rights));
		page.seq++;
	};
	assert.equal(advance().op, "join");
	accept("join");
	advance();
	await Promise.resolve();
	f.seek(0);
	assert.equal(advance().op, "ready");
	accept("ready");
	f.el.ended = true;
	f.el.dispatchEvent(new Event("ended"));
	await Promise.resolve();
	const ended = advance();
	assert.equal(ended.op, "ended");
	assert(!advance());
	const other = room.open();
	for (const op of ["join", "ready", "ended"]) assert(room.report(other, { op }, 0, rights));
	assert(!listener.rejected(ended));
	advance();
	await Promise.resolve();
	f.seek(0);
	assert.equal(f.client.snapshot().id, "b");
	assert.equal(advance().op, "ready");
	accept("ready");
	assert(listener.active);
	assert.equal(room.view(page).playing, 1);
	f.el.ended = true;
	f.el.dispatchEvent(new Event("ended"));
	await Promise.resolve();
	assert(!advance());
	assert(room.advance(2000));
	assert(!room.advance(2000));
});

test("a checkpoint projects elapsed media but cannot restore membership or authority", () => {
	const a = new SessionPool().open("alpha", queue(30000));
	const p = a.open();
	assert(a.shared({ op: "rate", rate: 2 }, 40));
	assert(a.report(p, { op: "join" }, 50, rights));
	assert(a.report(p, { op: "ready" }, 90, rights));
	const before = a.view(p);
	const checkpoint = a.snapshot(5090);
	assert.deepEqual(checkpoint, { pos: 10000, rate: 2, playing: true });
	assert.deepEqual(a.view(p), before);
	const restored = new SessionPool().open("alpha", { ...queue(30000), resume: { ...before, ...checkpoint } });
	const fresh = restored.open();
	const view = restored.view(fresh);
	assert.notEqual(view.lease, before.lease);
	assert.notEqual(view.barrier, before.barrier);
	assert.equal(view.local, "paused");
	assert.equal(view.joined, 0);
	assert.equal(view.playing, 0);
	assert.equal(restored.delay(0), undefined);
	assert(!restored.advance(50000));
	assert(!restored.report(p, { op: "ready" }, 100, rights));
	assert(!restored.report(fresh, { op: "join", guard: rights.guard, barrier: before.barrier }, 200, rights));
	assert.deepEqual(restored.snapshot(50000), { pos: 10000, rate: 2, playing: false });
	assert(restored.report(fresh, { op: "join" }, 50000, rights));
	assert(restored.report(fresh, { op: "ready" }, 50050, rights));
	assert(restored.shared({ op: "stop" }, 50100));
	assert.deepEqual(restored.snapshot(60000), { pos: 10100, rate: 2, playing: false });
	assert(restored.shared({ op: "reset" }, 60100));
	assert.deepEqual(restored.snapshot(60200), { pos: 0, rate: 2, playing: false });
});
test("restore accepts unknown duration and exact end but rejects invalid checkpoints", () => {
	const read = (duration, resume) => new SessionPool().open("test", { ...queue(duration), resume }).snapshot(5000);
	for (const duration of [0, 1000])
		assert.deepEqual(read(duration, { pos: 1000, rate: 0.5 }), { pos: 1000, rate: 0.5, playing: false });
	for (const resume of [
		{ pos: 1, rate: 0 },
		{ pos: 1, rate: 3 },
		{ pos: -1, rate: 1 },
		{ pos: 1.1, rate: 1 },
		{ pos: 1001, rate: 2 },
	])
		assert.deepEqual(read(1000, resume), { pos: 0, rate: 1, playing: false });
});

test("fixed, ranged and discrete speed providers retain position across policy changes", () => {
	const pool = new SessionPool();
	const resume = { pos: 230, rate: 1.75 };
	const fixed = pool.open("music", { ...queue(), speed: undefined, resume });
	assert.equal(fixed.speed, undefined);
	for (const rate of [0.5, 1, 1.75, 2]) assert(!fixed.shared({ op: "rate", rate }, 60));
	assert.deepEqual(fixed.snapshot(100), { pos: 230, rate: 1, playing: false });
	const ranged = pool.open("range", { ...queue(), speed: { min: 0.8, max: 1.8 }, resume });
	assert.deepEqual(ranged.snapshot(100), { pos: 230, rate: 1.75, playing: false });
	for (const rate of [0.8, 1.03, 1.8]) assert(ranged.shared({ op: "rate", rate }, 100));
	for (const rate of [0.75, 1.81, "1.5", NaN]) assert(!ranged.shared({ op: "rate", rate }, 101));
	const options = [1, 1.25, 1.5];
	const discrete = pool.open("spoken", { ...queue(), speed: { options }, resume });
	options.push(1.75);
	assert.deepEqual(discrete.speed, { options: [1, 1.25, 1.5] });
	assert.deepEqual(discrete.snapshot(100), { pos: 230, rate: 1, playing: false });
	const a = discrete.open(),
		b = discrete.open();
	for (const p of [a, b]) for (const op of ["join", "ready"]) assert(discrete.report(p, { op }, 100, rights));
	assert(discrete.shared({ op: "rate", rate: 1.5 }, 110));
	assert(!discrete.shared({ op: "rate", rate: 1.75 }, 120));
	for (const p of [a, b]) assert.equal(position(discrete.view(p), 1000, 210), 390);
});
test("invalid or single-speed policies expose no speed controls", () => {
	for (const speed of [
		{ min: 0, max: 2 },
		{ min: 1.1, max: 1.5 },
		{ min: 0.5, max: 3 },
		{ options: [1, 1] },
		{ options: [1, NaN] },
		{ options: [0.75, 1.5] },
		{ options: [1, 2], min: 1, max: 2 },
	]) {
		const room = new SessionPool().open("fixed", { ...queue(), speed });
		assert.equal(room.speed, undefined);
		assert(!room.shared({ op: "rate", rate: 1.5 }, 0));
	}
});
