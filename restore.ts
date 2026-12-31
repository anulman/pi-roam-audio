import type { DeviceScope } from "./device-contract.ts";
export type Bookmark = DeviceScope & {
	person: string;
	input?: string;
	output?: string;
	voice?: "muted" | "headset" | "open";
	music?: { id: string; agent: boolean };
};
const key = "anulman.audio.reload";
export function save(bookmark: Bookmark | undefined, departing = false) {
	try {
		if (bookmark) sessionStorage.setItem(key, JSON.stringify({ ...bookmark, departing }));
		else sessionStorage.removeItem(key);
	} catch {
		try {
			sessionStorage.removeItem(key);
		} catch {}
	}
}
export function take(): Bookmark | undefined {
	try {
		const item = sessionStorage.getItem(key);
		sessionStorage.removeItem(key);
		const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
		const discarded =
			typeof document !== "undefined" && (document as Document & { wasDiscarded?: boolean }).wasDiscarded;
		if (!item || (!discarded && nav?.type !== "reload")) return;
		const { person, session, conversation, voice, music, input, output, departing } = JSON.parse(item);
		if (typeof person !== "string" || typeof session !== "string" || typeof conversation !== "string") return;
		if (voice !== undefined && voice !== "muted" && voice !== "headset" && voice !== "open") return;
		if (music !== undefined && (typeof music?.id !== "string" || typeof music.agent !== "boolean")) return;
		if (input !== undefined && (!voice || typeof input !== "string" || !input)) return;
		if (output !== undefined && (typeof output !== "string" || !output)) return;
		if (voice || music)
			return {
				person,
				session,
				conversation,
				...(input && { input }),
				...(output && { output }),
				voice: voice && (discarded || departing !== true) ? "muted" : voice,
				music,
			};
	} catch {}
}

export type Owner = DeviceScope & { person: string };
export function matches(a: Owner, b: Owner) {
	return a.person === b.person && a.session === b.session && a.conversation === b.conversation;
}
export function sameIntent(a: Bookmark | undefined, b: Bookmark | undefined) {
	if (!a || !b) return a === b;
	return (
		matches(a, b) &&
		a.input === b.input &&
		a.output === b.output &&
		a.voice === b.voice &&
		a.music?.id === b.music?.id &&
		a.music?.agent === b.music?.agent
	);
}
export function choose(owners: Iterable<Owner>, read: (owner: Owner) => Omit<Bookmark, keyof Owner> | undefined) {
	const scopes: Owner[] = [];
	for (const owner of owners) if (!scopes.some((other) => matches(owner, other))) scopes.push(owner);
	const offers = scopes.map((owner) => ({ ...owner, ...read(owner) }));
	const speakers = offers.filter((item) => item.voice);
	if (speakers.length === 1) return speakers[0];
	const players = offers.filter((item) => item.music);
	if (!speakers.length && players.length === 1) return players[0];
}
