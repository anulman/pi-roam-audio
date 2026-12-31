import { contribute, type FacetHost, type PiRoamPrincipal, type RegistryTable } from "@earendil-works/pi-roam/v1";

import {
	AudioClients,
	AudioProviders,
	type ClientPort,
	clientInbox,
	type ProviderPort,
	providerInbox,
} from "./contract.web.ts";
import type { DeviceHub } from "./devices.ts";
import { npmMusic } from "./distribution.ts";
import { audio } from "./plugin.ts";
import { route } from "./route.ts";

export type Selection = { provider?: string; client?: string; allowed: () => boolean };
export function offers(client = false) {
	const tables = new WeakMap<object, Map<string, object>>();
	return {
		compose(table: RegistryTable<object>) {
			const result = new Map<string, object>();
			for (const row of table) {
				if (
					row.type !== undefined ||
					((!client || row.plugin !== npmMusic) && !/^git-[a-z0-9-]+$/.test(row.plugin)) ||
					row.plugin.length > 128 ||
					!row.value ||
					typeof row.value !== "object"
				)
					continue;
				if (table.filter((item) => item.plugin === row.plugin).length === 1) result.set(row.plugin, row.value);
			}
			const token = Object.freeze({});
			if (result.size === table.length) tables.set(token, result);
			return token;
		},
		read(token: object | undefined) {
			return token ? tables.get(token) : undefined;
		},
	};
}
export function registerRoutes(host: FacetHost<PiRoamPrincipal>, devices?: DeviceHub) {
	const providers = offers(),
		clients = offers(true);
	host.serve(AudioProviders, providers);
	host.serve(AudioClients, clients);
	let recover: (() => void) | undefined;
	let selection: Selection | undefined;
	let refresh: (() => void) | undefined;
	let running: ReturnType<typeof route> | undefined;
	function select(choice: Selection | undefined) {
		selection = choice;
		refresh?.();
	}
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
			const output = pair.provider ? outputs.get(pair.provider) : undefined,
				input = pair.client ? inputs.get(pair.client) : undefined;
			const from = pair.provider ? providers.read(p.value)?.get(pair.provider) : undefined,
				to = pair.client ? clients.read(c.value)?.get(pair.client) : undefined;
			if ((pair.provider && (!output || !from)) || (pair.client && (!input || !to)) || from === to) return;
			const current = () =>
				selection === pair &&
				pair.allowed() &&
				(pair.provider
					? providers.read(p.value)?.get(pair.provider) === from
					: providers.read(p.value)?.size === 0) &&
				(pair.client ? clients.read(c.value)?.get(pair.client) === to : clients.read(c.value)?.size === 0);
			if (!current()) return;
			const session = route(
				from ?? Object.freeze({}),
				to,
				current,
				devices,
				() => {
					if (running === session) select(undefined);
				},
				() => {
					setTimeout(() => {
						if (running === session && session.continuity.state === "held") recover?.();
					}, 2000);
				},
			);
			running = session;
			output?.set(session.provider);
			input?.set(session.client);
			active = {
				current,
				close: session.close,
				clear() {
					if (running === session) running = undefined;
					session.close();
					output?.set(undefined);
					input?.set(undefined);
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
		select,
		hold() {
			if (running?.continuity.state === "held") running.interrupt();
			else if (!running?.hold()) select(undefined);
		},
		get live() {
			return running?.continuity.state === "live";
		},
		get held() {
			return running?.continuity.state === "held";
		},
		onRecovery(callback: () => void) {
			recover = callback;
		},
		reconnect(fresh: () => Promise<boolean>) {
			return running?.reconnect(fresh);
		},
	};
}
