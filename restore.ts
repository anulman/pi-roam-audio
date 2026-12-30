import type { DeviceScope } from "./device-contract.ts";
export type Bookmark = DeviceScope & {
	person: string;
	voice?: "muted" | "open";
	music?: { id: string; agent: boolean };
};
const key = "anulman.audio.reload";
export function save(bookmark: Bookmark | undefined) {
	try {
		if (bookmark) sessionStorage.setItem(key, JSON.stringify(bookmark));
		else sessionStorage.removeItem(key);
	} catch {}
}
export function take(): Bookmark | undefined {
	try {
		const item = sessionStorage.getItem(key);
		sessionStorage.removeItem(key);
		const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
		if (!item || nav?.type !== "reload") return;
		const { person, session, conversation, voice, music } = JSON.parse(item);
		if (typeof person !== "string" || typeof session !== "string" || typeof conversation !== "string") return;
		if (voice !== undefined && voice !== "muted" && voice !== "open") return;
		if (music !== undefined && (typeof music?.id !== "string" || typeof music.agent !== "boolean")) return;
		if (voice || music) return { person, session, conversation, voice, music };
	} catch {}
}

export type Owner = DeviceScope & { person: string };
export function matches(a: Owner, b: Owner) {
	return a.person === b.person && a.session === b.session && a.conversation === b.conversation;
}
export function choose(owners: Iterable<Owner>, read: (owner: Owner) => Pick<Bookmark, "voice" | "music"> | undefined) {
	const scopes = Array.from(owners);
	const offers = scopes.map((owner) => ({ ...owner, ...read(owner) }));
	const speakers = offers.filter((item) => item.voice);
	if (speakers.length === 1) return speakers[0];
	const players = offers.filter((item) => item.music);
	if (!speakers.length && players.length === 1) return players[0];
}
