import type { AudioClient, ClientPort, Participant, ProviderPort } from "./contract.web.ts";
import { createCoordinator } from "./coordinator.ts";
import type { DeviceHub } from "./devices.ts";
import { createDriver } from "./driver.ts";
import type { PlaybackClient } from "./mixer.web.ts";
import { createPlaybackParticipants } from "./participants.ts";

export function route(providerKey: object, clientKey: object, current: () => boolean, devices?: DeviceHub) {
	const life = new AbortController();
	let open = true;
	let driver: ReturnType<typeof createDriver> | undefined;
	let binding: AbortController | undefined;
	let decoded: AudioClient | undefined;
	let pcm: PlaybackClient | undefined;
	const live = () => open && current();
	const files = createCoordinator(() => (live() ? decoded : undefined));
	const frames = createPlaybackParticipants(() => (live() && pcm ? [pcm] : []));
	function disconnect() {
		const previous = binding;
		binding = undefined;
		driver = undefined;
		decoded = undefined;
		pcm = undefined;
		files.changed();
		frames.changed();
		previous?.abort();
	}
	function bind(key: object, permission: AbortSignal, file?: AudioClient, samples?: PlaybackClient) {
		if (key !== clientKey || binding || !live() || !(permission instanceof AbortSignal) || permission.aborted) return;
		binding = new AbortController();
		decoded = file;
		pcm = samples;
		permission.addEventListener("abort", disconnect, { once: true, signal: binding.signal });
		return binding.signal;
	}
	const participant: Participant = {
		...(devices ? { devices: devices.provider(life.signal, live) } : {}),
		begin() {
			if (!live() || !binding) return;
			if (driver) return driver.begin();
			if (decoded) return files.begin();
			const attempt = frames.begin();
			if (attempt) return { ...attempt, beforeResume: () => true };
			return;
		},
	};
	const provider: ProviderPort = { provider: (key) => (key === providerKey && live() ? participant : undefined) };
	const client: ClientPort = {
		driver(key, permission) {
			const signal = bind(key, permission);
			if (!signal) return;
			driver = createDriver(signal, live, undefined, devices);
			return driver.client;
		},
		client: (key, receiver, permission) => bind(key, permission, receiver),
		pcm: (key, receiver, permission) => bind(key, permission, undefined, receiver),
	};
	return {
		provider,
		client,
		close() {
			open = false;
			life.abort();
			disconnect();
			files.dispose();
			frames.dispose();
		},
	};
}
