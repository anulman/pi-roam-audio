import assert from "node:assert/strict";
import test from "node:test";
import { createHost } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx, defineFacet } from "@earendil-works/pi-roam/v1";
import { AudioClients } from "../contract.web.ts";
import audio from "../web.ts";

test("exact client registry identity, no aliases or ambiguous selection", async () => {
	const host = createHost({ readyTimeout: 2000 });
	const coordinator = { name: "anulman.audio", facet: audio };
	const client = { prepare: () => false };
	const peer = (name) => ({ name, facet: defineFacet((_host, self) => self.contribute(AudioClients, client)) });
	const canonical = "anulman.music";
	try {
		await host.load([coordinator], ctx);
		const clients = await host.registry(AudioClients, ctx);
		assert.equal(clients.value, undefined);
		for (const [names, allowed] of [
			[[`${canonical}-suffix`], false],
			[["other.music"], false],
			[[canonical], true],
			[["other.music", canonical], true],
			[[], false],
		]) {
			await host.reload([coordinator, ...names.map(peer)], ctx);
			assert.equal(clients.value, allowed ? client : undefined, names.join(","));
		}
	} finally {
		await host.close(ctx);
	}
});

test("typed and duplicate client offers do not select an output", () => {
	let choose;
	const done = {};
	assert.throws(
		() =>
			audio.setup(
				{
					serve(key, handler) {
						if (key === AudioClients) {
							choose = handler.compose;
							throw done;
						}
					},
				},
				{},
			),
		(error) => error === done,
	);
	const offer = { plugin: "anulman.music", value: {} };
	assert.equal(choose([offer]), offer.value);
	assert.equal(choose([{ ...offer, type: "alternate" }]), undefined);
	assert.equal(choose([offer, { ...offer }]), undefined);
});
