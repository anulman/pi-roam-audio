import { allow, constant, defineFacet, deny, switchedOff } from "@earendil-works/pi-roam/v1";
import {
	type AppliedIdentity,
	type DiscoveryRows,
	type OwedState,
	ServerRuntime,
	type SourcesListing,
	type SwitchProjection,
} from "@earendil-works/pi-roam/v1/server";
import { declare } from "./debug-server.ts";
import { serveDevices } from "./device-chat-server.ts";
import {
	address,
	approvedNpm,
	distributionURL,
	gitMusic,
	gitVoice,
	npmAudio,
	npmMusic,
	repository,
} from "./distribution.ts";
import { serveSessions } from "./session-server.ts";
import { type Source, Sources } from "./sources.ts";
import { allowNative } from "./stream-http.ts";

type Deployment = { discovery: DiscoveryRows; applied: AppliedIdentity; owed: OwedState; projection: SwitchProjection };
function independent(list: Extract<SourcesListing, { kind: "ready" }>, repository: string, deployment?: Deployment) {
	const sources = list.sources.filter((s) => s.repository === repository);
	const matches = (r: { plugin: string }) => r.plugin === repository || r.plugin.startsWith(`${repository}/`);
	const folders = deployment?.discovery.plugins.filter(matches) ?? [];
	if (deployment) {
		const { owed, applied } = deployment;
		if (owed.repositories.some((r) => r.repository === repository)) return false;
		if (Object.values(applied.kinds).some((rows) => rows.some(matches))) return false;
	}
	if (
		repository === gitVoice &&
		deployment?.discovery.plugins.some((r) => r.manifest?.name === "badlogic.voice" && !matches(r))
	)
		return false;
	if (!sources.length) return !folders.length;
	const source = sources[0];
	if (
		!deployment ||
		sources.length !== 1 ||
		!source?.admitted ||
		source.shadows.length ||
		source.wanted !== null ||
		source.state?.kind !== "ready" ||
		source.case !== "current" ||
		source.pending !== null ||
		!folders.length
	)
		return false;
	return folders.every(({ manifest, origin, verdict }) => {
		if (!manifest || origin !== "installed" || verdict.kind !== "chosen") return false;
		const plugin = manifest.name;
		const rows = deployment.projection.filter((s) => s.plugin === plugin);
		return rows.length === 1 && !!rows[0] && switchedOff(rows[0].switch) && !deployment.owed.plugins[plugin];
	});
}
function selected(deployment: Deployment, id: string, keys: readonly string[]) {
	const name =
		id === repository || id === npmAudio
			? "anulman.audio"
			: id === gitMusic || id === npmMusic
				? "anulman.music"
				: id === gitVoice
					? "badlogic.voice"
					: undefined;
	if (deployment.owed.repositories.some((r) => keys.includes(r.repository))) return false;
	if (!name) return true;
	const folders = deployment.discovery.plugins.filter((r) => r.manifest?.name === name || keys.includes(r.plugin));
	const row = folders[0];
	const states = deployment.projection.filter((r) => r.plugin === name);
	return (
		folders.length === 1 &&
		row?.plugin === id &&
		row.manifest?.name === name &&
		row.origin === "installed" &&
		row.verdict.kind === "chosen" &&
		!deployment.owed.plugins[name] &&
		states.length === 1 &&
		!!states[0] &&
		!switchedOff(states[0].switch)
	);
}
export function eligible(list: SourcesListing, ids: readonly string[], absent = "", deployment?: Deployment): Source[] {
	if (list.kind !== "ready" || (absent && !independent(list, absent, deployment))) return [];
	const result: Source[] = [];
	for (const id of new Set(ids)) {
		const keys =
			id === "self" ? [repository, npmAudio] : id === gitMusic || id === npmMusic ? [gitMusic, npmMusic] : [id];
		const matches = list.sources.filter((row) => keys.includes(row.repository));
		const source = matches[0];
		if (
			matches.length !== 1 ||
			!source?.admitted ||
			source.shadows.length ||
			source.wanted !== null ||
			source.case !== "current" ||
			source.state.kind !== "ready" ||
			source.pending !== null
		)
			continue;
		const key = source.repository;
		if (id !== "self" && id !== key) continue;
		if (deployment && !selected(deployment, key, keys)) continue;
		const stamp = JSON.stringify([source.revision, source.layer, source.generation]);
		const artifact = source.running;
		if (artifact?.kind === "npm") {
			if (source.source === `npm:${artifact.name}` && approvedNpm(key, artifact.name, artifact.version))
				result.push({ id: key, kind: "npm", name: artifact.name, version: artifact.version, stamp });
			continue;
		}
		const git = artifact;
		if (
			!key.startsWith("git-") ||
			!source.pinned ||
			git?.kind !== "git" ||
			git.ref.kind !== "commit" ||
			!distributionURL(git.url) ||
			(key === repository && git.url !== address) ||
			(key === gitMusic && git.url !== "https://github.com/anulman/pi-roam-music") ||
			(key === gitVoice && git.url !== "https://github.com/anulman/pi-roam-voice") ||
			source.source !== `git:${git.url.slice(8)}` ||
			!/^[0-9a-f]{40}$/.test(git.commit)
		)
			continue;
		result.push({ id: key, kind: "git", url: git.url, commit: git.commit, stamp });
	}
	return result;
}
export default defineFacet((host, self) => {
	declare(host, self);
	serveDevices(host);
	allowNative(host);
	serveSessions(host, eligible);
	host.serve(
		Sources,
		({ ids, absent }, _principal, _admission, self) => {
			const runtime = self.registry(ServerRuntime);
			const sources = self.follow((observer, ctx) => runtime.value.plugins.sources.listed(observer, ctx));
			const keys = ids.split(",").slice(0, 3);
			const discovery = self.follow((o, c) => runtime.value.plugins.discovery(o, c));
			const applied = self.follow((o, c) => runtime.value.plugins.applied(o, c));
			const owed = self.follow((o, c) => runtime.value.plugins.owed(o, c));
			const projection = self.follow((o, c) => runtime.value.plugins.projection(o, c));
			return {
				verify: async () =>
					eligible(sources.value, keys, absent, {
						discovery: discovery.value,
						applied: applied.value,
						owed: owed.value,
						projection: projection.value,
					}),
				eligible: self.derive(
					[sources, discovery, applied, owed, projection],
					([list, discovery, applied, owed, projection]) =>
						eligible(list, keys, absent, { discovery, applied, owed, projection }),
				),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("Playback requires a signed-in person")),
		},
	);
});
