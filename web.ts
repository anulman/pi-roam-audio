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
import { registerRoutes } from "./routes.ts";
import { Sources } from "./sources.ts";

export default defineFacet((host, self) => {
	inspect(host, self);
	const devices = new DeviceHub();
	installDeviceChat(self, devices);
	const routes = registerRoutes(host, devices);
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
			if (!connected || !person) return;
			const restore = () => {
				if (!routes.held) devices.enable();
			};
			restore();
			window.addEventListener("pageshow", restore);
			return () => {
				window.removeEventListener("pageshow", restore);
				devices.suspend();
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
			if (person) return () => devices.reset();
		}, [person]);
		useLayoutEffect(() => {
			if (!person || !revision) return;
			const revoke = () => routes.select(undefined);
			window.addEventListener("pagehide", revoke);
			return () => {
				window.removeEventListener("pagehide", revoke);
				revoke();
			};
		}, [person, revision]);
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
				if (!reconnecting.current) bind();
				else
					void fresh().then((ok) => {
						if (ok) bind();
					});
			}
			routes.onRecovery(recover);
		}, [page, person, connected, provider, client, revision, providers, clients, remote, sources, overlap]);
		return null;
	});
});
