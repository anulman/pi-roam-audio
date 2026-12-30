import assert from "node:assert/strict";
import test from "node:test";
import { Quarantine } from "../continuity.ts";
import { muted } from "./interruption-fixture.mjs";

for (const event of [
	"return",
	"authority",
	"room",
	"pause",
	"stop",
	"native",
	"ordinary",
	"repeat",
	"lost",
	"lock",
	"shared",
])
	test(`quarantine: ${event}`, async (t) => {
		const f = await muted("playing", true);
		const close = () => {
			q.close();
			f.close();
		};
		const q = new Quarantine(close);
		t.after(close);
		const ready = Promise.withResolvers();
		const lease = f.system.attached();
		if (event !== "ordinary") f.interrupt();
		const scope = new AbortController();
		const voice = f.duplex.quarantine(scope.signal, close);
		assert(voice);
		assert(
			q.hold({
				check: voice.check,
				hold: () => f.quarantine(true),
				verify: () => ready.promise,
				release() {
					scope.abort();
					voice.release();
					assert(f.quarantine(false));
				},
			}),
		);
		const pending = q.reconnect(async () => event !== "authority");
		assert.equal(q.view.state, "held");
		assert(!f.client.dispatch({ type: "play" }));
		f.action("togglemicrophone", { isActivating: true });
		if (event === "native") {
			f.release();
			f.native();
		}
		if (event === "pause" || event === "stop") f.action(event);
		if (event === "repeat") assert(!q.hold({}));
		if (event === "lock" || event === "shared") f.client.dispatch({ ...f.settings, [event]: false });
		await Promise.resolve();
		if (event === "lost") close();
		ready.resolve(event !== "room");
		await pending;
		if (["room", "lost", "authority", "shared"].includes(event)) {
			assert(lease.aborted);
			assert.equal(q.view.state, "closed");
			return;
		}
		assert.equal(q.view.state, "live");
		assert.equal(f.system.attached(), lease);
		f.release();
		assert(f.el.paused);
		if (f.el.src) f.native();
		assert.equal(f.el.paused, !["return", "repeat"].includes(event));
		f.stale({});
		assert(f.duplex.muted && !f.events.includes("input"));
		assert.equal(f.log.filter((x) => x === "play").length, 1);
	});

for (const phase of ["route", "room"]) {
	test(`a second disconnect during ${phase} verification cannot release or close the next attempt`, async () => {
		const stalled = Promise.withResolvers();
		let checks = 0,
			releases = 0,
			signal;
		const gap = new Quarantine(() => assert.fail());
		assert(
			gap.hold({
				check: () => true,
				hold: () => true,
				verify: async (s) => {
					checks++;
					if (phase === "room" && checks === 1) {
						signal = s;
						return stalled.promise;
					}
					return true;
				},
				release: () => {
					releases++;
				},
			}),
		);
		const first = gap.reconnect(async () => (phase === "route" ? stalled.promise : true));
		await new Promise((resolve) => setImmediate(resolve));
		gap.interrupt();
		if (phase === "room") assert(signal.aborted);
		stalled.resolve(true);
		await first;
		assert.equal(gap.view.state, "held");
		assert.equal(releases, 0);
		await gap.reconnect(async () => true);
		assert.equal(releases, 1);
		assert.equal(checks, phase === "room" ? 2 : 1);
		gap.close();
	});
}

test("muted quarantine retains the existing track through speech loss, never owner or device loss", async (t) => {
	const f = await muted("playing", true);
	t.after(f.close);
	f.room.online = false;
	const scope = new AbortController();
	const guard = f.duplex.quarantine(scope.signal, () => assert.fail());
	assert(guard?.check());
	assert(f.quarantine(true));
	f.action("togglemicrophone", { isActivating: true });
	assert(f.duplex.muted && !f.events.includes("input"));
	f.room.awaiting = true;
	assert(guard.check());
	f.room.owner = false;
	assert(!guard.check());
	f.room.owner = true;
	f.tap.readyState = "ended";
	assert(!guard.check());
	scope.abort();
});

test("a muted idle Voice lease survives a room outage without attaching Music or restarting the loop", async (t) => {
	const f = await muted("idle", true);
	t.after(f.close);
	assert(!f.system.attached() && f.el.loop);
	const lease = f.system.idle();
	const scope = new AbortController();
	f.room.online = false;
	const guard = f.duplex.quarantine(scope.signal, () => assert.fail());
	assert(guard?.check());
	assert(f.quarantine(true));
	assert(f.el.paused && !f.el.loop);
	f.room.online = true;
	assert(f.quarantine(false));
	scope.abort();
	guard.release();
	assert.equal(f.system.idle(), lease);
	assert(!f.system.attached() && f.el.paused && f.duplex.muted);
	assert.equal(f.events.filter((event) => event === "capture").length, 1);
});
