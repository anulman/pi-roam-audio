import assert from "node:assert/strict";
import test from "node:test";
import { createHost } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx, defineFacet } from "@earendil-works/pi-roam/v1";
import { AudioClients, AudioProviders, clientInbox, providerInbox } from "../contract.web.ts";
import { address, compatible, optionalProvider, repository } from "../distribution.ts";
import { offers, registerRoutes } from "../routes.ts";
import { eligible } from "../server.ts";

const provider = "git-provider",
	client = "git-client",
	other = "git-other";
test("only unique untyped Git markers are eligible and none are readable from the public value", () => {
	const registry = offers();
	const item = { plugin: client, value: {}, version: 2 };
	const token = registry.compose([item]);
	assert.deepEqual(Object.keys(token), []);
	assert.equal(registry.read(token).get(client), item.value);
	for (const table of [[item, item], [{ ...item, type: "object" }], [{ ...item, plugin: "alias" }]])
		assert.equal(registry.read(registry.compose(table)), undefined);
	assert.equal(registry.read(registry.compose([])).size, 0);
});

test("only manager-approved exact current HTTPS commit pins are candidates", () => {
	const running = {
		kind: "git",
		url: "https://github.com/anulman/pi-roam-synthetic",
		ref: { kind: "commit" },
		commit: "7".repeat(40),
	};
	const row = {
		source: "git:github.com/anulman/pi-roam-synthetic",
		repository: client,
		running,
		pinned: true,
		revision: 1,
		generation: null,
		layer: "app",
		wanted: null,
		shadows: [],
		admitted: true,
		case: "current",
		state: { kind: "ready" },
		pending: null,
	};
	const sources = (...rows) => eligible({ kind: "ready", sources: rows }, [client]);
	assert.deepEqual(sources(row), [
		{ kind: "git", id: client, url: running.url, commit: running.commit, stamp: JSON.stringify([1, "app", null]) },
	]);
	assert.deepEqual(sources(row, row), []);
	const source = { ...row, repository: provider, boundary: [] };
	const found = {
		plugin: provider,
		origin: "installed",
		manifest: { name: "example.adapter" },
		verdict: { kind: "chosen" },
	};
	const off = {
		discovery: { plugins: [found] },
		applied: { kinds: { web: [] } },
		owed: { plugins: {}, repositories: [] },
		projection: [{ plugin: "example.adapter", switch: { kind: "free", on: false, from: "app" } }],
	};
	const check = (changes, entry = source) =>
		eligible({ kind: "ready", sources: [row, entry] }, [client], provider, { ...off, ...changes });
	assert.deepEqual(check({}), sources(row));
	assert.deepEqual(check({}, { ...source, pending: { kind: "remove" } }), []);
	for (const changes of [
		{ discovery: { plugins: [] } },
		{ discovery: { plugins: [{ ...found, verdict: { kind: "refused" } }] } },
		{ discovery: { plugins: [{ ...found, plugin: other }] } },
		{ projection: [] },
		{ projection: [{ plugin: "example.adapter", switch: { kind: "free", on: true } }] },
		{ applied: { kinds: { web: [{ plugin: provider }] } } },
		{ owed: { plugins: { "example.adapter": "off" }, repositories: [] } },
	])
		assert.deepEqual(check(changes), []);
	const absence = optionalProvider(Object.freeze({ provider: Object.freeze({ id: provider }) }));
	assert.equal(absence, provider);
	for (const extra of [
		{ repository: provider },
		{ repository: provider, pending: {} },
		{ ...row, repository: provider, admitted: false },
	]) {
		assert.deepEqual(eligible({ kind: "ready", sources: [row, extra] }, [client], absence), []);
	}
	assert.deepEqual(
		eligible({ kind: "ready", sources: [row, { repository: "git-stock" }] }, [client], absence),
		sources(row),
	);
	for (const change of [
		{ source: "git:github.com/other/pi-roam-synthetic" },
		{ repository: other },
		{ running: null },
		{ case: "changed" },
		{ pending: {} },
		{ state: { kind: "missing" } },
		{ admitted: false },
		{ pinned: false },
	])
		assert.deepEqual(sources({ ...row, ...change }), []);
	for (const change of [
		{ kind: "dir" },
		{ url: "http://example.test" },
		{ commit: "1234" },
		...["tag", "branch", "head"].map((kind) => ({ ref: { kind } })),
	])
		assert.deepEqual(sources({ ...row, running: { ...running, ...change } }), []);
});

function adapter(name) {
	const key = Object.freeze({});
	const inbox = name === provider ? providerInbox(name) : clientInbox(name);
	const privatePorts = new WeakMap();
	const facet = defineFacet((host, self) => {
		host.serve(inbox, {
			compose(rows) {
				const value = Object.freeze({});
				const trusted = rows.filter(
					(r) => r.plugin === "git-audio" && r.type === "anulman.audio.routes" && r.version === 1,
				);
				if (trusted.length === 1) privatePorts.set(value, trusted[0].value);
				return value;
			},
		});
		self.contribute(name === provider ? AudioProviders : AudioClients, key);
	});
	return { name, facet, key, inbox, read: (host) => privatePorts.get(host.usableRegistry(inbox)?.value) };
}
const turn = () => new Promise((r) => setImmediate(r));
test("two clients coexist; only the approved role can bind, and old ports expire", async () => {
	const host = createHost({ readyTimeout: 1500 });
	let routes;
	const audio = {
		name: "git-audio",
		facet: defineFacet((h) => {
			routes = registerRoutes(h);
		}),
	};
	const a = adapter(provider),
		b = adapter(client),
		c = adapter(other);
	const impostor = {
		name: "git-pretender",
		facet: defineFacet((_, self) => self.contribute(b.inbox, { client: () => assert.fail("wrong endpoint") })),
	};
	const grant = new AbortController();
	try {
		await host.load([a, b, c, audio, impostor], ctx);
		await turn();
		assert(!a.read(host) && !b.read(host) && !c.read(host));
		routes.select({ provider, client, allowed: () => true });
		await turn();
		const p = a.read(host),
			q = b.read(host);
		assert(p && q && !c.read(host));
		assert(!p.provider(b.key) && !q.client(c.key, {}, grant.signal));
		const participant = p.provider(a.key);
		assert.equal(p.provider(a.key), participant);
		const attached = q.client(b.key, {}, grant.signal);
		assert(attached && !attached.aborted);
		assert(!q.client(b.key, {}, grant.signal));
		routes.select({ provider, client: other, allowed: () => true });
		assert(attached.aborted);
		await turn();
		assert(!b.read(host) && c.read(host));
		assert(!p.provider(a.key) && !q.client(b.key, {}, grant.signal));
		assert.throws(() => participant.openDuplex(grant.signal), { name: "InvalidStateError" });
		const binding = c.read(host).client(c.key, {}, grant.signal);
		await host.reload([a, b, audio, impostor], ctx);
		await turn();
		assert(binding.aborted && !a.read(host));
	} finally {
		await host.close(ctx);
	}
});

for (const collision of ["registration", "inbox"])
	test(`first-served ${collision} conflict cannot receive a callback or playback endpoint`, async () => {
		const host = createHost({ readyTimeout: 1000 });
		const a = adapter(provider),
			b = adapter(client),
			c = adapter(other);
		const seen = [];
		const rival = {
			name: "git-aaa",
			facet: defineFacet((h) =>
				h.serve(collision === "registration" ? AudioClients : b.inbox, {
					compose(rows) {
						seen.push(...rows.map((r) => r.value));
						return Object.freeze({});
					},
				}),
			),
		};
		let routes;
		const audio = {
			name: "git-audio",
			facet: defineFacet((h) => {
				routes = registerRoutes(h);
			}),
		};
		try {
			const result = await host.load([rival, a, b, c, audio], ctx);
			assert(result.failed.length);
			await turn();
			routes?.select({ provider, client, allowed: () => true });
			await turn();
			assert(!a.read(host) && !b.read(host) && !c.read(host));
			assert(seen.every((value) => value === b.key || value === c.key || value === undefined));
			if (collision === "registration") assert(seen.includes(b.key));
			if (collision === "inbox") {
				routes.select({ provider, client: other, allowed: () => true });
				await turn();
				assert(a.read(host) && c.read(host));
			}
		} finally {
			await host.close(ctx);
		}
	});

test("roles bind to this distribution and exact revisions, never a legacy or mutable marker", () => {
	const audio = "1".repeat(40);
	const engine = { kind: "git", id: repository, url: address, commit: audio };
	const out = Object.freeze({ kind: "git", id: provider, url: `${address}-provider`, commit: "2".repeat(40) });
	const input = { kind: "git", id: client, url: `${address}-client`, commit: "3".repeat(40) };
	const from = Object.freeze({ audio }),
		to = Object.freeze({ audio, provider: out });
	const all = [engine, out, input];
	assert(compatible(all, provider, client, from, to));
	for (const rows of [
		[],
		[engine, input],
		[...all, out],
		[engine, out, { ...input, url: "https://github.com/unrelated/pi-roam-client" }],
		[{ ...engine, commit: input.commit }, out, input],
		[engine, { ...out, commit: input.commit }, input],
	])
		assert(!compatible(rows, provider, client, from, to));
	for (const bad of [
		{},
		Object.freeze({}),
		Object.freeze({ audio: input.commit }),
		{ audio },
		Object.freeze({
			get audio() {
				return audio;
			},
		}),
	])
		assert(!compatible(all, provider, client, bad, to));
	for (const bad of [
		Object.freeze({ audio }),
		Object.freeze({ audio, provider: { ...out } }),
		Object.freeze({ audio, provider: Object.freeze({ ...out, id: client }) }),
	])
		assert(!compatible(all, provider, client, from, bad));
	assert(!compatible(all, client, provider, from, to));
});

for (const state of ["absent", "malformed"])
	test(`standalone endpoint with ${state} provider registry`, async () => {
		const host = createHost({ readyTimeout: 1500 });
		let routes;
		const module = {
			name: "git-audio",
			facet: defineFacet((h) => {
				routes = registerRoutes(h);
			}),
		};
		const b = adapter(client);
		const invalid = {
			name: "git-synthetic",
			facet: defineFacet((_, self) => {
				if (state === "malformed") self.contribute(AudioProviders, "untyped");
			}),
		};
		try {
			assert.deepEqual((await host.load([b, module, invalid], ctx)).failed, []);
			await turn();
			routes.select({ client, allowed: () => true });
			await turn();
			assert.equal(!!b.read(host), state === "absent");
		} finally {
			await host.close(ctx);
		}
	});
