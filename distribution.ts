import type { Source } from "./sources.ts";

export const repository = "git-pi-roam-audio-wjc2uisaqpisp";
export const address = "https://github.com/anulman/pi-roam-audio";

export function distributionURL(url: string) {
	return /^https:\/\/github\.com\/anulman\/pi-roam-[a-z0-9-]+$/.test(url) && url.length <= 512;
}
function field(marker: unknown, key: string): unknown {
	if (!marker || typeof marker !== "object" || !Object.isFrozen(marker)) return;
	return Object.getOwnPropertyDescriptor(marker, key)?.value;
}

export function compatible(sources: readonly Source[], provider: string, client: string, from: object, to: object) {
	if (sources.length !== 3 || new Set([repository, provider, client]).size !== 3 || from === to) return false;
	if (!sources.every((row) => distributionURL(row.url) && /^[0-9a-f]{40}$/.test(row.commit))) return false;
	const self = sources.find((row) => row.id === repository && row.url === address);
	const output = sources.find((row) => row.id === provider);
	const input = sources.find((row) => row.id === client);
	if (!self || !input || !output || new Set(sources.map((row) => row.url)).size !== 3) return false;
	try {
		const pin = field(to, "provider");
		return (
			field(from, "audio") === self.commit &&
			field(to, "audio") === self.commit &&
			field(pin, "id") === output.id &&
			field(pin, "url") === output.url &&
			field(pin, "commit") === output.commit
		);
	} catch {
		return false;
	}
}

export function standalone(sources: readonly Source[], client: string, marker: object) {
	if (sources.length !== 2 || client === repository) return false;
	const self = sources.find((row) => row.id === repository && row.url === address);
	const input = sources.find((row) => row.id === client);
	if (
		!self ||
		!input ||
		input.url === address ||
		!distributionURL(input.url) ||
		!sources.every((row) => /^[0-9a-f]{40}$/.test(row.commit))
	)
		return false;
	try {
		return field(marker, "audio") === self.commit;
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
