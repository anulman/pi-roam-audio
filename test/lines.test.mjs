import assert from "node:assert/strict";
import test from "node:test";
import { compatible, gitMusic, gitVoice, npmAudio, npmMusic, repository, standalone } from "../distribution.ts";
import { offers } from "../routes.ts";
import { eligible } from "../server.ts";

const commit = "1".repeat(40);
function row(id, name, version) {
	const url = `https://github.com/anulman/pi-roam-${name}`;
	return {
		repository: id,
		source: version ? `npm:pi-roam-${name}` : `git:${url.slice(8)}`,
		running: version
			? { kind: "npm", name: `pi-roam-${name}`, version }
			: { kind: "git", url, commit, ref: { kind: "commit" } },
		pinned: !version,
		admitted: true,
		case: "current",
		state: { kind: "ready" },
		pending: null,
		wanted: null,
		shadows: [],
		revision: 1,
		generation: null,
		layer: "app",
	};
}
const voice = row(gitVoice, "voice");
const from = Object.freeze({ audio: commit, npmAudio: "0.10" });
const to = Object.freeze({ ...from, provider: Object.freeze({ id: gitVoice, url: voice.running.url, commit }) });
const listed = (...sources) => ({ kind: "ready", sources });
test("typed Git and npm identities support either channel, with or without Git Voice", () => {
	for (const audio of [row(repository, "audio"), row(npmAudio, "audio", "0.10.0"), row(npmAudio, "audio", "0.10.7")]) {
		for (const music of [
			row(gitMusic, "music"),
			row(npmMusic, "music", "0.18.0"),
			row(npmMusic, "music", "0.18.5"),
		]) {
			const id = music.repository;
			const proof = eligible(listed(audio, voice, music), ["self", gitVoice, id]);
			assert(compatible(proof, gitVoice, id, from, to));
			assert(standalone(eligible(listed(audio, music), ["self", id]), id, to));
			assert(
				!compatible(
					proof,
					gitVoice,
					id,
					from,
					Object.freeze({ ...to, provider: Object.freeze({ ...to.provider, commit: "2".repeat(40) }) }),
				),
			);
			const old = Object.freeze({ audio: commit, provider: to.provider });
			if (!audio.pinned || !music.pinned) assert(!compatible(proof, gitVoice, id, from, old));
		}
	}
});
test("never admit stale, conflicting or unsupported rows or a Music provider", () => {
	const audio = row(npmAudio, "audio", "0.10.1"),
		music = row(npmMusic, "music", "0.18.1");
	const pair = (a, m, ...other) => standalone(eligible(listed(a, m, ...other), ["self", npmMusic]), npmMusic, to);
	assert(pair(audio, music));
	for (const alias of [row(repository, "audio"), row(gitMusic, "music"), audio, music])
		assert(!pair(audio, music, alias));
	for (const changes of [
		{ shadows: ["app"] },
		{ pending: {} },
		{ wanted: audio.running },
		{ admitted: false },
		{ case: "changed" },
		{ source: music.source },
		{ running: music.running },
		{ running: { ...audio.running, version: "0.11.0" } },
		{ running: { ...audio.running, version: "0.10.1-beta" } },
	])
		assert(!pair({ ...audio, ...changes }, music));
	for (const version of ["0.17.9", "0.19.0", "0.18.0-rc.1", "0.0.0-stage"])
		assert(!pair(audio, row(npmMusic, "music", version)));
	const table = [{ plugin: npmMusic, value: to, version: 2 }];
	const providers = offers(),
		clients = offers(true);
	assert(!providers.read(providers.compose(table)));
	assert.equal(clients.read(clients.compose(table)).get(npmMusic), to);
});

test("a new Music client advertises whole pairs, never crossed or mutable pins", () => {
	const audio = row(repository, "audio"),
		music = row(npmMusic, "music", "0.18.1");
	const next = "2".repeat(40);
	const newer = (item) => ({ ...item, running: { ...item.running, commit: next } });
	const current = Object.freeze({ ...to, audio: next, provider: Object.freeze({ ...to.provider, commit: next }) });
	const both = Object.freeze({ ...to, current });
	const match = (a, v, key, client = both) =>
		compatible(eligible(listed(a, v, music), ["self", gitVoice, npmMusic]), gitVoice, npmMusic, key, client);
	const nextKey = Object.freeze({ ...from, audio: next });
	const recovered = "3".repeat(40);
	const recovery = Object.freeze({
		...to,
		audio: recovered,
		provider: Object.freeze({ ...to.provider, commit: recovered }),
	});
	const updated = Object.freeze({ ...both, recovery });
	const restored = (item) => ({ ...item, running: { ...item.running, commit: recovered } });
	const recoveredKey = Object.freeze({ ...from, audio: recovered });
	assert(match(restored(audio), restored(voice), recoveredKey, updated));
	assert(!match(restored(audio), newer(voice), recoveredKey, updated));
	assert(!match(newer(audio), restored(voice), nextKey, updated));
	assert(
		!match(restored(audio), restored(voice), recoveredKey, Object.freeze({ ...both, recovery: { ...recovery } })),
	);
	assert(match(audio, voice, from));
	assert(match(newer(audio), newer(voice), nextKey));
	assert(!match(newer(audio), voice, nextKey));
	assert(!match(audio, newer(voice), from));
	assert(!match(newer(audio), newer(voice), nextKey, to));
	assert(!match(newer(audio), newer(voice), nextKey, Object.freeze({ ...to, current: { ...current } })));
	const npm = row(npmAudio, "audio", "0.10.1");
	assert(match(npm, voice, from));
	assert(match(npm, newer(voice), nextKey));
	assert(!match(npm, voice, nextKey));
	assert(standalone(eligible(listed(newer(audio), music), ["self", npmMusic]), npmMusic, both));
});
