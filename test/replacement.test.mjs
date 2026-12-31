import assert from "node:assert/strict";
import test from "node:test";
import { playing, setup } from "./driver-fixture.mjs";

function replace(f, from = "A", extra = {}) {
	return f.client.dispatch({
		type: "switch",
		from,
		explicitRequest: true,
		selection: {
			current: {
				id: "new",
				title: "new",
				mime: "audio/flac",
				size: 8192,
				read: async (_, n) => new Uint8Array(n),
				...extra,
			},
		},
	});
}

test("only an explicit switch on the current playing output can cross its own pause", async () => {
	const f = setup();
	const lease = await playing(f);
	const binding = lease.attached();
	const old = f.handlers.get("pause");
	assert(!replace(f, "stale"));
	assert(!replace(f, "A", { available: () => false }));
	assert(!replace(f, "A", { blob: () => new Blob(["x"]) }));
	assert(!replace(f, "A", { resolve: async () => 8192 }));
	assert.equal(f.el.paused, false);
	assert(replace(f));
	await Promise.resolve();
	old({});
	assert.equal(f.client.snapshot().phase, "playing");
	assert.equal(f.client.snapshot().id, "new");
	assert.equal(lease.attached(), binding);
	assert(!replace(f));
	assert.deepEqual(f.log, ["gesture", "attach", "open", "play", "cancel", "open", "play"]);
	f.grant.abort();
});

for (const reason of [
	"pause",
	"native",
	"stop",
	"foreign",
	"parent",
	"inactive",
	"interruption",
	"missing-proof",
	"lease",
	"revoke",
	"clock",
	"no-intent",
	"seeking",
]) {
	test(`no handoff on ${reason}`, async () => {
		const f = setup();
		const lease = await playing(f);
		if (reason === "pause") f.action("pause");
		if (reason === "native") f.media.playbackState = "paused";
		if (reason === "stop") f.action("stop");
		if (reason === "foreign") f.media.metadata = {};
		if (reason === "parent") navigator.mediaSession.playbackState = "paused";
		if (reason === "inactive") f.session.state = "inactive";
		if (reason === "missing-proof") f.session.type = "playback";
		if (reason === "interruption") f.transition("interrupted", f.session);
		if (reason === "clock") f.transition("suspended");
		if (reason === "lease") lease.cancel();
		if (reason === "revoke") f.grant.abort();
		if (reason === "seeking") f.el.seeking = true;
		if (reason === "no-intent") assert(!f.client.dispatch({ type: "switch", from: "A", selection: {} }));
		else assert(!replace(f));
		assert.equal(f.log.filter((v) => v === "open").length, 1);
		assert.equal(f.log.filter((v) => v === "play").length, 1);
		f.grant.abort();
	});
}
for (const loss of [
	"command-during-pause",
	"command-during-reset",
	"pause-event",
	"stop",
	"revoke",
	"interruption",
	"late",
	"reject",
	"session-paused",
]) {
	test(`native switch cannot restart after ${loss}`, async (t) => {
		const f = setup();
		await playing(f);
		const ready = Promise.withResolvers();
		f.el.block = ready.promise;
		if (loss === "command-during-pause") {
			const pause = f.el.pause;
			f.el.pause = () => {
				f.el.pause = pause;
				pause.call(f.el);
				f.action("pause");
			};
		}
		if (loss === "command-during-reset") {
			const load = f.el.load;
			f.el.load = () => {
				load.call(f.el);
				f.client.dispatch({ type: "pause" });
			};
		}
		if (loss === "late") t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
		const during = loss.startsWith("command-");
		assert.equal(replace(f), !during);
		if (loss === "pause-event") {
			f.el.pause();
			f.el.dispatchEvent(new Event("pause"));
		}
		if (loss === "stop") f.action("stop");
		if (loss === "revoke") f.grant.abort();
		if (loss === "interruption") f.transition("interrupted", f.session);
		if (loss === "late") t.mock.timers.tick(10001);
		if (loss === "session-paused") f.media.playbackState = "paused";
		if (loss === "reject") ready.reject(new Error("refused"));
		else ready.resolve();
		await new Promise((r) => setImmediate(r));
		assert.notEqual(f.client.snapshot().phase, "playing");
		assert.equal(f.log.filter((v) => v === "play").length, during ? 1 : 2);
		f.grant.abort();
	});
}
