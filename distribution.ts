import type { Source } from "./sources.ts";

export const repository = "git-pi-roam-audio-wjc2uisaqpisp";
export const address = "https://github.com/anulman/pi-roam-audio";
export const npmAudio = "npm-pi-roam-audio-sogc5c67vr76d";
export const npmMusic = "npm-pi-roam-music-k4x25bzmidzeh";
export const gitMusic = "git-pi-roam-music-ore2i5pzsdzxv";
export const gitVoice = "git-pi-roam-voice-qh6hfixjg3hei";

export function distributionURL(url: string) {
	return /^https:\/\/github\.com\/anulman\/pi-roam-[a-z0-9-]+$/.test(url) && url.length <= 512;
}
export function approvedNpm(id: string, name: string, version: string) {
	const match = /^0\.(10|18)\.(0|[1-9]\d*)$/.exec(version);
	return (
		!!match &&
		Number.isSafeInteger(Number(match[2])) &&
		(match[1] === "10" ? id === npmAudio && name === "pi-roam-audio" : id === npmMusic && name === "pi-roam-music")
	);
}
function field(marker: unknown, key: string): unknown {
	if (!marker || typeof marker !== "object" || !Object.isFrozen(marker)) return;
	return Object.getOwnPropertyDescriptor(marker, key)?.value;
}
function accepts(self: Source, peer: Source, marker: object) {
	if (self.kind === "git") {
		if (self.id !== repository || self.url !== address || field(marker, "audio") !== self.commit) return false;
	} else if (self.id !== npmAudio || field(marker, "npmAudio") !== "0.10") return false;
	if (peer.kind === "npm") return peer.id === npmMusic && field(marker, "npmAudio") === "0.10";
	if (self.kind === "npm")
		return (
			(peer.id === gitMusic && peer.url === "https://github.com/anulman/pi-roam-music") ||
			(peer.id === gitVoice && peer.url === "https://github.com/anulman/pi-roam-voice")
		);
	return peer.url !== address;
}
function engine(sources: readonly Source[]) {
	if (
		!sources.every((row) =>
			row.kind === "npm"
				? approvedNpm(row.id, row.name, row.version)
				: distributionURL(row.url) && /^[0-9a-f]{40}$/.test(row.commit),
		)
	)
		return;
	if (new Set(sources.map((row) => (row.kind === "git" ? row.url : row.name))).size !== sources.length) return;
	return sources.find((row) => row.id === repository || row.id === npmAudio);
}
// Older Audio understands the primary tuple. Never combine a provider pin from one release with the other's Audio pin.
function clientMarkers(input: Source, marker: object) {
	if (input.id !== npmMusic && input.id !== gitMusic) return [marker];
	const pairs = [marker];
	for (const name of ["current", "recovery"]) {
		const pair = field(marker, name);
		if (pair && typeof pair === "object" && Object.isFrozen(pair)) pairs.push(pair);
	}
	return pairs;
}
export function compatible(sources: readonly Source[], provider: string, client: string, from: object, to: object) {
	if (sources.length !== 3 || from === to) return false;
	const self = engine(sources);
	const output = sources.find((row) => row.id === provider);
	const input = sources.find((row) => row.id === client);
	if (!self || !input || output?.kind !== "git" || new Set([self.id, provider, client]).size !== 3) return false;
	if (
		(self.kind === "npm" || input.kind === "npm") &&
		(provider !== gitVoice ||
			output.url !== "https://github.com/anulman/pi-roam-voice" ||
			(client !== npmMusic && client !== gitMusic))
	)
		return false;
	try {
		if (!accepts(self, output, from)) return false;
		return clientMarkers(input, to).some((marker) => {
			const pin = field(marker, "provider");
			return (
				accepts(self, input, marker) &&
				field(marker, "audio") === field(from, "audio") &&
				field(pin, "id") === output.id &&
				field(pin, "url") === output.url &&
				field(pin, "commit") === output.commit
			);
		});
	} catch {
		return false;
	}
}
export function standalone(sources: readonly Source[], client: string, marker: object) {
	if (sources.length !== 2) return false;
	const self = engine(sources),
		input = sources.find((row) => row.id === client);
	if (!self || !input || client === self.id) return false;
	try {
		return clientMarkers(input, marker).some((candidate) => accepts(self, input, candidate));
	} catch {
		return false;
	}
}
export function optionalProvider(marker: object) {
	try {
		const pin = field(marker, "provider");
		if (pin === undefined && !Object.hasOwn(marker, "provider")) return "";
		const id = field(pin, "id");
		if (typeof id === "string" && id.length <= 128 && /^git-[a-z0-9-]+$/.test(id)) return id;
	} catch {}
	return undefined;
}
