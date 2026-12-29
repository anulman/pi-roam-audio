import { contribute, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { pageHold, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect } from "react";
import { AudioClients, AudioReady } from "./contract.web.ts";
import { createCoordinator } from "./coordinator.ts";
import { PlaybackClients } from "./mixer.web.ts";
import { createPlaybackParticipants, trustedClients } from "./participants.ts";
import { audio } from "./plugin.ts";

type Participant = Pick<ReturnType<typeof createCoordinator>, "begin">;
const participants = plugin("badlogic.voice").registry<Participant, Participant | undefined>("output-participant", {
	version: 1,
});
// Generic clients need a separately reviewed build-time identity grant. Existing Music stays on v1.
export default playbackFacet([]);
export function playbackFacet(trusted: readonly string[]) {
	const allowPlayback = Object.freeze([...trusted]);
	return defineFacet((host, self) => {
		host.serve(PlaybackClients, { compose: (table) => trustedClients(table, allowPlayback) });
		host.serve(AudioClients, {
			compose(table) {
				const matches = table.filter(({ plugin, type }) => type === undefined && plugin === "anulman.music");
				return matches.length === 1 ? matches[0]?.value : undefined;
			},
		});
		let active: Participant | undefined;
		const participant = { begin: () => active?.begin() };
		self.contribute(participants, participant);
		const lifetime = audio.id("lifetime");
		host.serve(AudioReady, { compose: (table) => table.find((entry) => entry.type === lifetime)?.value });
		let compatible = false;
		let update: ((value: boolean) => void) | undefined;
		pageHold(self, function Compatibility() {
			const selected = useRegistry(participants) === participant;
			useLayoutEffect(() => {
				compatible = selected;
				update?.(selected);
				return () => {
					compatible = false;
					update?.(false);
				};
			}, [selected]);
			return null;
		});
		contribute(host, lifetime, (life) => {
			const ready = life.writable(false);
			life.contribute(AudioReady, ready);
			const set = (value: boolean) => ready.set(value);
			const clients = life.registry(AudioClients);
			const music = createCoordinator(() => clients.value);
			const playback = life.registry(PlaybackClients);
			const generic = createPlaybackParticipants(() => playback.value);
			life.on(clients, music.changed);
			life.on(playback, generic.changed);
			const coordinator = {
				begin() {
					const legacy = music.begin();
					const mix = generic.begin();
					if (!mix) return legacy;
					return {
						cancel() {
							mix.cancel();
							legacy?.cancel();
						},
						attached: () => legacy?.attached(),
						beforeResume: (explicit: boolean) => legacy?.beforeResume(explicit) ?? true,
						attach(context: AudioContext, proof?: () => AbortSignal | undefined) {
							legacy?.attach(context, proof);
							mix.attach(context);
						},
					};
				},
				dispose() {
					generic.dispose();
					music.dispose();
				},
			};
			life.open(
				async () => {
					active = coordinator;
					update = set;
					set(compatible);
					return coordinator;
				},
				(current) => {
					if (active === current) {
						active = undefined;
						update = undefined;
					}
					current.dispose();
				},
			);
		});
	});
}
