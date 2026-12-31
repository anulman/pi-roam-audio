import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, type SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { standalone } from "./distribution.ts";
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
	const bindings = new Map<object, ReturnType<typeof provide> & { identity: string }>();

	const sourcesChanged = new EventTarget();
	let available: ((port: SessionPort) => SourcesListing | undefined) | undefined;
	host.serve(queues, {
		compose(rows) {
			const registry: SessionPort = {
				sourcesChanged,
				sessions(key) {
					const list = available?.(registry);
					if (!list) return;
					const matches = rows.filter((row) => row.value === key);
					const row = matches[0];
					if (
						!row ||
						matches.length !== 1 ||
						row.type !== undefined ||
						rows.some((other) => other !== row && other.plugin === row.plugin)
					)
						return;
					const sources = eligible(list, ["self", row.plugin]);
					if (!standalone(sources, row.plugin, key)) return;
					const identity = JSON.stringify(sources);
					let port = bindings.get(key);
					if (port?.identity !== identity) {
						port?.close();
						port = { ...provide(pool), identity };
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
		const sources = life.follow((o, c) => runtime.value.plugins.sources.listed(o, c));

		const prune = (port?: SessionPort) => {
			for (const [key, binding] of bindings) {
				if (port?.sessions(key) === binding.sessions) continue;
				if (bindings.get(key) === binding) bindings.delete(key);
				binding.close();
			}
		};
		life.on(current, () => prune(current.value));
		life.on(sources, () => {
			available = (port) => (port === current.value ? sources.value : undefined);
			prune(current.value);
			sourcesChanged.dispatchEvent(new Event("change"));
		});
		life.open(
			async () => true,
			() => {
				available = undefined;
				prune();
			},
		);
	});
}
