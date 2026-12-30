import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, type SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { repository, standalone } from "./distribution.ts";
import { audio } from "./plugin.ts";
import { SessionPool } from "./session-clock.ts";
import type { Source } from "./sources.ts";
import type { SessionPort, Sessions, SessionTransport } from "./transport-contract.ts";

const queues = audio.registry<object, SessionPort>("queues", { version: 1 });
function provide(pool: SessionPool) {
	const rooms = new Map<string, SessionTransport>();
	let closed = false;
	const sessions: Sessions = {
		open(session, provider) {
			if (closed || rooms.has(session)) return;
			const transport = pool.open(session, provider, () => rooms.delete(session));
			rooms.set(session, transport);
			return transport;
		},
	};
	return {
		sessions,
		close() {
			closed = true;
			for (const room of rooms.values()) room.dispose();
		},
	};
}
export function serveSessions(
	host: FacetHost<PiRoamPrincipal>,
	eligible: (list: SourcesListing, ids: readonly string[]) => Source[],
) {
	const pool = new SessionPool();
	const bindings = new Map<object, ReturnType<typeof provide>>();

	const lists = new WeakMap<object, { list: SourcesListing; current: () => SessionPort | undefined }>();
	host.serve(queues, {
		compose(rows) {
			const sources = rows.find((r) => r.type === "anulman.audio.session-sources" && r.plugin === repository);
			const proof = sources && lists.get(sources.value);
			const allowed = new Set<object>();
			if (proof)
				for (const { plugin, type, value } of rows) {
					if (type === undefined && standalone(eligible(proof.list, [repository, plugin]), plugin, value))
						allowed.add(value);
				}
			const registry: SessionPort = {
				sessions(key) {
					if (registry !== proof?.current() || !allowed.has(key)) return;
					let port = bindings.get(key);
					if (!port) {
						port = provide(pool);
						bindings.set(key, port);
					}
					return port.sessions;
				},
			};
			return registry;
		},
	});
	contribute(host, audio.id("session-sources"), (life) => {
		const runtime = life.registry(ServerRuntime);
		const current = life.registry(queues);
		let closed = false;
		const sources = life.follow((o, c) => runtime.value.plugins.sources.listed(o, c));
		life.contribute(
			queues,
			life.derive([sources], ([list]) => {
				const tag = Object.freeze({});
				lists.set(tag, { list, current: () => (closed ? undefined : current.value) });
				return tag;
			}),
		);

		const prune = (port?: SessionPort) => {
			for (const [key, binding] of bindings) {
				if (port?.sessions(key) === binding.sessions) continue;
				bindings.delete(key);
				binding.close();
			}
		};
		life.on(current, () => prune(current.value));
		life.open(
			async () => true,
			() => {
				closed = true;
				prune();
			},
		);
	});
}
