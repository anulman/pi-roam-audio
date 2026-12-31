import assert from "node:assert/strict";
import test from "node:test";
import { createHost } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx, defineFacet } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { address, repository } from "../distribution.ts";
import { audio } from "../plugin.ts";
import { eligible } from "../server.ts";
import { serveSessions } from "../session-server.ts";

const commit = "7".repeat(40),
	queues = audio.registry("queues", { version: 1 });
function pin(repository, url) {
	return {
		source: `git:${url.slice(8)}`,
		repository,
		running: { kind: "git", url, commit, ref: { kind: "commit" } },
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
}
function adapter(name, hash = commit) {
	const key = Object.freeze({ audio: hash });
	return { name, key, facet: defineFacet((_, self) => self.contribute(queues, key)) };
}
const turn = () => new Promise((r) => setImmediate(r));
test("late providers, exact pins and stale session ports on a Chord host", async (t) => {
	const errors = [];
	const host = createHost({ readyTimeout: 1500, onError: (error) => errors.push(error) });
	t.after(() => host.close(ctx));
	const songs = adapter("git-songs"),
		second = adapter("git-secondary"),
		unknown = adapter("git-other"),
		wrong = adapter("git-mismatch", "a".repeat(40));
	const value = {
		kind: "ready",
		sources: [
			pin(repository, address),
			...[songs, second, wrong].map(({ name }) => pin(name, `https://github.com/anulman/pi-roam-${name}`)),
		],
	};
	const runtime = {
		name: "runtime",
		facet: defineFacet((h) =>
			h.serve(ServerRuntime, {
				compose: () => ({ plugins: { sources: { listed: async () => ({ value, detach() {} }) } } }),
			}),
		),
	};
	const module = { name: repository, facet: defineFacet((h) => serveSessions(h, eligible)) };
	const read = () => host.usableRegistry(queues).value;
	assert.deepEqual((await host.load([runtime, module], ctx)).failed, []);
	await turn();
	const old = read();
	assert(!old.sessions(songs.key));
	assert.deepEqual((await host.reload([runtime, module, songs, second, unknown, wrong], ctx)).failed, []);
	await turn();
	const active = read();
	assert(!active.sessions(unknown.key));
	assert(!active.sessions(wrong.key));
	assert(!active.sessions({ ...songs.key }));
	const first = active.sessions(songs.key),
		other = active.sessions(second.key);
	assert(first && other && first !== other);
	const provider = { current: () => ({ key: "track", duration: 1000 }) };
	const room = first.open("a", provider),
		b = other.open("a", { ...provider, speed: { options: [1, 1.5, 2] } });
	assert(!room.shared({ op: "rate", rate: 1.5 }, 0));
	assert(b.shared({ op: "rate", rate: 1.5 }, 0));
	assert(!b.shared({ op: "rate", rate: 1.25 }, 0));
	assert(!first.open("a", provider));
	const join = (r) => r.report(r.open(), { op: "join" }, 0, { manage: true, guard: "session" });
	assert(join(room));
	assert(!join(b));
	assert.deepEqual((await host.reload([runtime, module, second], ctx)).failed, []);
	await turn();
	assert(!active.sessions(songs.key));
	assert(!read().sessions(songs.key));
	assert(!first.open("another", provider));
	assert(!join(room));
	assert.equal(read().sessions(second.key), other);
	assert(join(b));
	assert.deepEqual((await host.reload([runtime, module], ctx)).failed, []);
	await turn();
	assert(!join(b));
	assert.deepEqual((await host.reload([runtime], ctx)).failed, []);
	await turn();
	assert(!host.usableRegistry(queues));
	assert.deepEqual(errors, []);
});

test("a duplicate registry declaration fails activation instead of creating another Audio transport", async (t) => {
	const host = createHost({ readyTimeout: 1500 });
	t.after(() => host.close(ctx));
	const unavailable = Object.freeze({ sessions: () => undefined });
	const rival = { name: "git-aaa", facet: defineFacet((h) => h.serve(queues, { compose: () => unavailable })) };
	const module = { name: repository, facet: defineFacet((h) => serveSessions(h, eligible)) };
	const result = await host.load([rival, module], ctx);
	assert(result.failed.length);
	assert.equal(host.usableRegistry(queues).value, unavailable);
});
