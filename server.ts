import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, type SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { declare } from "./debug-server.ts";
import { distributionURL } from "./distribution.ts";
import { type Source, Sources } from "./sources.ts";
import { allowNative } from "./stream-http.ts";

export function eligible(list: SourcesListing, ids: readonly string[]): Source[] {
	if (list.kind !== "ready") return [];
	const result: Source[] = [];
	for (const id of new Set(ids)) {
		const matches = list.sources.filter((row) => row.repository === id);
		const source = matches[0];
		if (
			matches.length !== 1 ||
			!source?.admitted ||
			!source.pinned ||
			source.case !== "current" ||
			source.state.kind !== "ready" ||
			source.pending !== null
		)
			continue;
		const git = source.running;
		if (
			git?.kind !== "git" ||
			git.ref.kind !== "commit" ||
			!distributionURL(git.url) ||
			source.source !== `git:${git.url.slice(8)}` ||
			!/^[0-9a-f]{40}$/.test(git.commit)
		)
			continue;
		result.push({ id, url: git.url, commit: git.commit });
	}
	return result;
}
export default defineFacet((host, self) => {
	declare(host, self);
	allowNative(host);
	host.serve(
		Sources,
		({ ids }, _principal, _admission, self) => {
			const runtime = self.registry(ServerRuntime);
			const sources = self.follow((observer, ctx) => runtime.value.plugins.sources.listed(observer, ctx));
			return { eligible: self.derive([sources], ([list]) => eligible(list, ids.split(",").slice(0, 3))) };
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("Playback requires a signed-in person")),
		},
	);
});
