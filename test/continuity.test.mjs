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
