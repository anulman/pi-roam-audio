import { contribute, type FacetHost, type PiRoamPrincipal, type RegistryTable } from "@earendil-works/pi-roam/v1";

import {
	AudioClients,
	AudioProviders,
	type ClientPort,
	clientInbox,
	type ProviderPort,
	providerInbox,
} from "./contract.web.ts";
import { audio } from "./plugin.ts";
import { route } from "./route.ts";

export type Selection = { provider: string; client: string; allowed: () => boolean };
export function offers() {
	const tables = new WeakMap<object, Map<string, object>>();
	return {
		compose(table: RegistryTable<object>) {
			const result = new Map<string, object>();
			for (const row of table) {
				if (
					row.type !== undefined ||
					!/^git-[a-z0-9-]+$/.test(row.plugin) ||
					row.plugin.length > 128 ||
					!row.value ||
					typeof row.value !== "object"
				)
					continue;
				if (table.filter((item) => item.plugin === row.plugin).length === 1) result.set(row.plugin, row.value);
			}
			const token = Object.freeze({});
			tables.set(token, result);
			return token;
		},
		read(token: object | undefined) {
			return token ? tables.get(token) : undefined;
		},
	};
}
export function registerRoutes(host: FacetHost<PiRoamPrincipal>) {
	const providers = offers(),
		clients = offers();
	host.serve(AudioProviders, providers);
	host.serve(AudioClients, clients);
	let selection: Selection | undefined;
	let refresh: (() => void) | undefined;
	contribute(host, audio.id("routes"), (life) => {
		const p = life.registry(AudioProviders),
			c = life.registry(AudioClients);
		const outputs = new Map<string, ReturnType<typeof life.writable<ProviderPort | undefined>>>();
		const inputs = new Map<string, ReturnType<typeof life.writable<ClientPort | undefined>>>();
		for (const id of providers.read(p.value)?.keys() ?? []) {
			const port = life.writable<ProviderPort | undefined>(undefined);
			life.contribute(providerInbox(id), port);
			outputs.set(id, port);
		}
		for (const id of clients.read(c.value)?.keys() ?? []) {
			const port = life.writable<ClientPort | undefined>(undefined);
			life.contribute(clientInbox(id), port);
			inputs.set(id, port);
		}
		let active: { current: () => boolean; close: () => void; clear: () => void } | undefined;
		function apply() {
			if (active?.current()) return;
			const old = active;
			active = undefined;
			old?.clear();
			const pair = selection;
			if (!pair) return;
			const output = outputs.get(pair.provider),
				input = inputs.get(pair.client);
			const from = providers.read(p.value)?.get(pair.provider),
				to = clients.read(c.value)?.get(pair.client);
			if (!output || !input || !from || !to || from === to) return;
			const current = () =>
				selection === pair &&
				pair.allowed() &&
				providers.read(p.value)?.get(pair.provider) === from &&
				clients.read(c.value)?.get(pair.client) === to;
			if (!current()) return;
			const session = route(from, to, current);
			output.set(session.provider);
			input.set(session.client);
			active = {
				current,
				close: session.close,
				clear() {
					session.close();
					output.set(undefined);
					input.set(undefined);
				},
			};
		}
		life.on(p, apply);
		life.on(c, apply);
		life.open(
			async () => {
				refresh = apply;
				apply();
				return apply;
			},
			(onChange) => {
				if (refresh === onChange) refresh = undefined;
				active?.close();
			},
		);
	});
	return {
		providers: providers.read,
		clients: clients.read,
		select(choice: Selection | undefined) {
			selection = choice;
			refresh?.();
		},
	};
}
