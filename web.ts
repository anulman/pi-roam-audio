import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	PageConnection,
	pageHold,
	useAction,
	useHeld,
	useHost,
	useMe,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef } from "react";
import { AudioClients, AudioProviders } from "./contract.web.ts";
import { inspect } from "./debug-web.ts";
import { installDeviceChat } from "./device-chat.web.tsx";
import { DeviceHub } from "./devices.ts";
import { compatible, optionalProvider, repository, standalone } from "./distribution.ts";
import { installRestore } from "./restore.web.tsx";
import { registerRoutes } from "./routes.ts";
import { Sources } from "./sources.ts";

export default defineFacet((host, self) => {
	inspect(host, self);
	const devices = new DeviceHub();
	installDeviceChat(self, devices);
	let deviceOwner: { person: string } | undefined;
	installRestore(host, self, devices, () => deviceOwner?.person);
	const routes = registerRoutes(host, devices);
	let selection:
		| { person: string; revision: string; providers: object; clients: object; release: () => void }
		| undefined;
	pageHold(self, function Playback() {
		const page = useHost();
		const me = useMe();
		const person = me?.kind === "person" ? me.person : undefined;
		const providers = useRegistry(AudioProviders),
			clients = useRegistry(AudioClients);
		const outputs = routes.providers(providers),
			inputs = routes.clients(clients);
		const output = outputs?.size === 1 ? outputs.entries().next().value : undefined;
		const input = inputs?.size === 1 ? inputs.entries().next().value : undefined;
		const connected = useRegistry(PageConnection) === "connected";
		useLayoutEffect(() => {
			if (deviceOwner && deviceOwner.person !== person) devices.reset();
			if (!person) return;
			const owner = { person };
			deviceOwner = owner;
			const restore = () => {
				if (!routes.held) devices.enable();
			};
			if (connected) {
				restore();
				window.addEventListener("pageshow", restore);
			} else devices.suspend();
			return () => {
				window.removeEventListener("pageshow", restore);
				queueMicrotask(() => {
					if (deviceOwner === owner) {
						deviceOwner = undefined;
						devices.reset();
					}
				});
			};
		}, [person, connected]);
		const absent = output ? "" : input && outputs?.size === 0 ? optionalProvider(input[1]) : undefined;
		const onlyProvider = !!output && inputs?.size === 0;
		const params =
			person && absent !== undefined && (input || onlyProvider)
				? { absent, ids: [repository, output?.[0], input?.[0]].filter(Boolean).join(",") }
				: undefined;
		const proof = useHeld(Sources, params, ["eligible"]);
		const remote = proof.kind === "ready" ? proof.held.plain : undefined;
		const { overlap } = useAction(remote);
		const sources = proof.kind === "ready" ? proof.held.data.eligible : undefined;
		const provider = output?.[0],
			client = input?.[0];
		const revision =
			onlyProvider && output && sources && standalone(sources, output[0], output[1])
				? sources.find((row) => row.id === provider)?.commit
				: input &&
						sources &&
						(output
							? compatible(sources, output[0], input[0], output[1], input[1])
							: outputs?.size === 0 && standalone(sources, input[0], input[1]))
					? sources.find((row) => row.id === client)?.commit
					: undefined;
		const reconnecting = useRef(false);
		const epoch = useRef(0);
		const applied = useRef<number | undefined>(undefined);
		useLayoutEffect(() => {
			if (!person || !revision || !providers || !clients) return;
			if (!connected) reconnecting.current = true;
			return () => {
				epoch.current++;
			};
		}, [person, revision, providers, clients, connected]);

		useLayoutEffect(() => {
			const old = selection;
			if (!person || !revision || !providers || !clients) {
				old?.release();
				return;
			}
			if (
				old &&
				(old.person !== person ||
					old.revision !== revision ||
					old.providers !== providers ||
					old.clients !== clients ||
					routes.held)
			)
				old.release();

			const release = () => {
				if (selection?.release !== release) return;
				selection = undefined;
				routes.select(undefined);
			};
			selection = { person, revision, providers, clients, release };
			window.addEventListener("pagehide", release);
			return () => {
				window.removeEventListener("pagehide", release);
				queueMicrotask(release);
			};
		}, [person, revision, providers, clients]);
		useLayoutEffect(() => {
			const token = epoch.current;
			if (!person || !revision || !remote || !sources || applied.current === token) return;
			applied.current = token;
			const allowed = () =>
				page.usableRegistry(AudioProviders)?.value === providers &&
				page.usableRegistry(AudioClients)?.value === clients;
			if (!connected) {
				routes.hold();
				return;
			}
			const fresh = async () => {
				const result = await overlap((ctx) => remote.verify({}, ctx));
				return (
					token === epoch.current &&
					page.usableRegistry(PageConnection)?.value === "connected" &&
					allowed() &&
					result.kind === "done" &&
					result.value.length === sources.length &&
					sources.every(({ id, url, commit }) =>
						result.value.some((row) => row.id === id && row.url === url && row.commit === commit),
					)
				);
			};
			const recover = () => {
				if (page.usableRegistry(PageConnection)?.value !== "connected") return;
				void routes.reconnect(fresh)?.then(() => {
					if (token === epoch.current && !routes.held) devices.enable();
				});
			};
			if (routes.held) recover();
			else {
				const bind = () => routes.select({ provider, client, allowed });
				if (!reconnecting.current) {
					if (!routes.live) bind();
				} else
					void fresh().then((ok) => {
						if (ok) bind();
					});
			}
			routes.onRecovery(recover);
		}, [page, person, connected, provider, client, revision, providers, clients, remote, sources, overlap]);
		return null;
	});
});
