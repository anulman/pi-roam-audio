import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./native-fixture.mjs";

test("a child renderer and PCM are mutually exclusive, with gain across element pauses", async () => {
	const { el, view, output, hide, levels, nodes } = setup();
	const route = output.native(el);
	assert.deepEqual(Object.keys(route).sort(), ["dispose", "gain", "signal"]);
	assert.ok(Object.isFrozen(route));
	assert.equal(output.native(new view.HTMLAudioElement()), undefined);
	const signal = new AbortController().signal;
	await assert.rejects(output.stream({}, signal), /Unavailable/);
	await assert.rejects(output.decode(new ArrayBuffer(1), signal), /Unavailable/);
	hide();
	el.paused = false;
	assert.ok(route.gain(0.2));
	el.pause();
	assert.ok(route.gain(1));
	assert.equal(nodes.size, 2);
	for (const value of [-1, 2, NaN, Infinity]) assert.ok(!route.gain(value));
	assert.deepEqual(levels, [
		[0.2, 2, 0.012],
		[1, 2, 0.085],
	]);
	el.paused = false;
	route.dispose();
	assert.ok(el.paused);
	assert.equal(nodes.size, 0);
	assert.ok(route.signal.aborted);
	assert.ok(!route.gain(1));
	assert.equal(output.native(new view.HTMLAudioElement()), undefined);
});
test("cannot bind over a pending decode or a paused decoded track", async () => {
	const { output, el } = setup();
	const pending = output.decode(new ArrayBuffer(1), new AbortController().signal);
	assert.equal(output.native(el), undefined);
	const track = await pending;
	assert.equal(output.native(el), undefined);
	track.dispose();
	output.native(el).dispose();
});
test("child primer proof is not proof for a paused parent", () => {
	const { el, output, hide, media, top, view } = setup();
	const route = output.native(el);
	hide();
	const signal = new AbortController().signal;
	media.playbackState = "paused";
	assert.equal(output.requestStart(signal), undefined);
	top.playbackState = "paused";
	assert.equal(output.requestStart(signal, true), undefined);
	top.playbackState = "none";
	const start = output.requestStart(signal, true);
	assert.ok(output.usePrepared(signal, start));
	media.playbackState = "playing";
	assert.ok(start.finish());
	assert.ok(!start.finish());
	const changed = output.requestStart(signal);
	view.navigator.mediaSession = { playbackState: "none" };
	assert.ok(!output.usePrepared(signal, changed));
	assert.ok(changed.signal.aborted);
	route.dispose();
});
for (const cause of ["frame", "session", "context", "lease"])
	test(`cut an active child route and pending start on ${cause} loss`, () => {
		const { el, output, view, context, hide, audioSession, nodes } = setup();
		const route = output.native(el);
		hide();
		el.paused = false;
		const signal = new AbortController().signal,
			start = output.requestStart(signal);
		assert.ok(output.usePrepared(signal, start));
		if (cause === "lease") output.revoke();
		else if (cause === "frame") view.dispatchEvent(new Event("pagehide"));
		else {
			const target = cause === "context" ? context : audioSession;
			target.state = "interrupted";
			target.dispatchEvent(new Event("statechange"));
			target.state = cause === "context" ? "running" : "active";
			target.dispatchEvent(new Event("statechange"));
		}
		assert.ok(el.paused);
		assert.ok(route.signal.aborted);
		assert.equal(nodes.size, 0);
		assert.ok(start.signal.aborted);
		assert.ok(!start.finish());
	});
test("reject preloaded, playing, detached and capture elements", () => {
	const { el, output, view } = setup();
	for (const props of [
		{ readyState: 1 },
		{ networkState: 2 },
		{ ownerDocument: { defaultView: view } },
		{ autoplay: true },
		{ hasAttribute: () => true },
		{ srcObject: {} },
		{ paused: false },
		{ querySelector: () => ({}) },
	]) {
		const candidate = Object.assign(new el.constructor(), props);
		assert.equal(output.native(candidate), undefined);
		assert.equal(candidate.paused, props.paused ?? true);
	}
});

test("unwind a failed connection", () => {
	const { el, output, nodes } = setup(true);
	assert.equal(output.native(el), undefined);
	assert.equal(nodes.size, 0);
});
test("only bind after emptying the exact primer, then isolate retired callbacks", () => {
	const { el, output, nodes, view } = setup();
	el.paused = false;
	el.readyState = 4;
	el.networkState = 1;
	assert.equal(output.native(el), undefined);
	el.pause();
	assert.equal(output.native(el), undefined);
	el.readyState = el.networkState = 0;
	const route = output.native(el);
	assert.ok(route);
	route.dispose();
	const next = new view.HTMLAudioElement();
	const nextRoute = output.native(next);
	next.paused = false;
	route.dispose();
	assert.ok(!next.paused);
	assert.equal(nodes.size, 2);
	assert.ok(nextRoute.gain(1));
	output.revoke();
});
