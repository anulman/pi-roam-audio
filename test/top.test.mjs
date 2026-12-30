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
