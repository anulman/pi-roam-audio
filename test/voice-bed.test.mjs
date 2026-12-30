import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import { createDriver } from "../driver.ts";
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
