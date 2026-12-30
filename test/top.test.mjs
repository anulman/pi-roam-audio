import assert from "node:assert/strict";
import test from "node:test";
import { Top } from "../top.ts";

test("only a mounted top document can create a player", () => {
	globalThis.document = { body: {} };
	globalThis.window = { top: {} };
	assert.equal(Top.create(), undefined);
	window.top = window;
	document.body = null;
	assert.equal(Top.create(), undefined);
});

test("a player cannot issue Blob URLs outside its own document or lifetime", () => {
	globalThis.document = { body: {}, createElement: () => ({ ownerDocument: document }) };
	globalThis.window = {};
	window.top = window;
	const player = Top.create();
	const audio = player.createAudio();
	const file = { blob: () => new Blob(["a"]) };
	const { signal } = new AbortController();
	assert.throws(() => player.open(file, signal, { ownerDocument: {} }), /Wrong playback document/);
	assert.match(player.open(file, signal, audio), /^blob:/);
	player.dispose();
	assert.equal(player.createAudio(), undefined);
	assert.throws(() => player.open(file, signal, audio), { name: "AbortError" });
});

test("a native decoder does not imply a range transport", () => {
	globalThis.document = {
		body: {},
		createElement: () => ({ canPlayType: (mime) => (mime === 'audio/mp4; codecs="alac"' ? "" : "maybe") }),
	};
	globalThis.window = {};
	window.top = window;
	const top = Top.create();
	assert.equal(top.supports("audio/mp4", "blob"), true);
	assert.equal(top.supports('audio/mp4; codecs="alac"', "blob"), false);
	assert.equal(top.supports("audio/mp4", "range"), false);
	let probes = 0;
	window.ManagedMediaSource = {
		isTypeSupported: () => {
			probes++;
			return false;
		},
	};
	for (let i = 0; i < 5000; i++) assert.equal(top.supports("audio/flac", "range"), false);
	assert.equal(probes, 1);
	assert.equal(top.supports("audio/flac", "blob"), true);
	top.dispose();
	window.ManagedMediaSource = { isTypeSupported: (mime) => mime === 'audio/mp4; codecs="fLaC"' };
	const next = Top.create();
	assert.equal(next.supports("audio/flac", "range"), true);
	next.dispose();
	assert.equal(next.supports("audio/flac", "range"), false);
});
