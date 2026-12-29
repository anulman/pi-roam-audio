import { defineFacet } from "@earendil-works/pi-roam/v1";
import { PageConnection, pageHold, useHeld, useHost, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect } from "react";
import { AudioClients, AudioProviders } from "./contract.web.ts";
import { inspect } from "./debug-web.ts";
import { compatible, optionalProvider, repository, standalone } from "./distribution.ts";
import { registerRoutes } from "./routes.ts";
import { Sources } from "./sources.ts";

export default defineFacet((host, self) => {
	inspect(host, self);
	const routes = registerRoutes(host);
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
		const absent = output ? "" : input && outputs?.size === 0 ? optionalProvider(input[1]) : undefined;
		const params =
			person && connected && absent !== undefined && input
				? { absent, ids: [repository, output?.[0], input[0]].filter(Boolean).join(",") }
				: undefined;
		const proof = useHeld(Sources, params, ["eligible"]);
		const sources = proof.kind === "ready" ? proof.held.data.eligible : undefined;
		const provider = output?.[0],
			client = input?.[0];
		const revision =
			input &&
			sources &&
			(output
				? compatible(sources, output[0], input[0], output[1], input[1])
				: outputs?.size === 0 && standalone(sources, input[0], input[1]))
				? sources.find((row) => row.id === client)?.commit
				: undefined;
		useLayoutEffect(() => {
			if (!connected || !person || !client || !revision) return;
			const allowed = () =>
				page.usableRegistry(PageConnection)?.value === "connected" &&
				page.usableRegistry(AudioProviders)?.value === providers &&
				page.usableRegistry(AudioClients)?.value === clients;
			routes.select({ provider, client, allowed });
			return () => routes.select(undefined);
		}, [page, person, connected, provider, client, revision, providers, clients]);
		return null;
	});
});
