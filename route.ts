import { type Monitor, Quarantine } from "./continuity.ts";
import type { AudioClient, ClientPort, Participant, ProviderPort } from "./contract.web.ts";
import { createCoordinator } from "./coordinator.ts";
import { type DeviceHub, trusted } from "./devices.ts";
import { diag } from "./diagnostics.ts";
import { createDriver } from "./driver.ts";
import { createDuplex, preview } from "./duplex/index.ts";
import { capture } from "./duplex/recording.ts";
import type { PlaybackClient } from "./mixer.web.ts";
import { createPlaybackParticipants } from "./participants.ts";
import { AudioMix, voiceSystem } from "./system.ts";
import { prepareBackground } from "./voice-bed.ts";

export function route(
	providerKey: object,
	clientKey: object | undefined,
	current: () => boolean,
	devices?: DeviceHub,
	revoke?: () => void,
	speechLost?: () => void,
) {
	const life = new AbortController();
	let open = true;
	let driver: ReturnType<typeof createDriver> | undefined;
	let binding: AbortController | undefined;
	let decoded: AudioClient | undefined;
	let pcm: PlaybackClient | undefined;
	const valid = () => open && current();
	let duplex: ReturnType<typeof createDuplex> | undefined;
	let monitor: Monitor | undefined;
	const gap = new Quarantine(() => revoke?.());
	const continuity = gap.view;
	let recording: AbortController | undefined;
	let previews = new AbortController();
	const live = () => valid() && continuity.state === "live";
	const files = createCoordinator(() => (live() ? decoded : undefined));
	const frames = createPlaybackParticipants(() => (live() && pcm ? [pcm] : []));
	function disconnect() {
		if (open && continuity.state === "held") revoke?.();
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
		if (
			!clientKey ||
			key !== clientKey ||
			binding ||
			!live() ||
			!(permission instanceof AbortSignal) ||
			permission.aborted
		)
			return;
		binding = new AbortController();
		decoded = file;
		pcm = samples;
		permission.addEventListener("abort", disconnect, { once: true, signal: binding.signal });
		return binding.signal;
	}
	const mix = new AudioMix();
	let active: AbortSignal | undefined;
	let independent: AbortSignal | undefined;
	function begin() {
		if (live() && !clientKey && active) return prepareBackground(active);
		if (!live() || !binding) return;
		if (driver) return driver.begin() ?? driver.prepareBackground();
		if (decoded) return files.begin();
		const attempt = frames.begin();
		if (attempt) return { ...attempt, beforeResume: () => true };
	}
	const participant: Participant = {
		continuity,
		hold(signal) {
			if (signal !== active || signal.aborted || !valid() || !monitor || !speechLost) return false;
			if (continuity.state === "held") return true;
			if (!hold("speech")) {
				revoke?.();
				return false;
			}
			speechLost();
			return true;
		},
		monitor(signal, proof) {
			if (signal === active && !signal.aborted && live() && !monitor) monitor = proof;
		},
		...(devices ? { devices: devices.provider(life.signal, live) } : {}),
		async preview(owner, source) {
			if (!live() || !(owner instanceof AbortSignal) || owner.aborted)
				throw new DOMException("Preview unavailable", "InvalidStateError");
			const scope = new AbortController();
			const signal = AbortSignal.any([life.signal, owner, scope.signal, previews.signal]);
			try {
				return await preview(
					signal,
					voiceSystem(signal, live, mix, () => undefined),
					source,
				);
			} finally {
				scope.abort();
			}
		},
		async record(event, owner, handle, lost, frame) {
			if (!live() || !trusted(event) || owner.aborted || recording || (active && !active.aborted))
				throw new DOMException("Voice unavailable", "InvalidStateError");
			const id = handle ? devices?.recordingInput(handle) : undefined;
			if (handle && !id) throw new DOMException("Selected input unavailable", "OverconstrainedError");
			const scope = new AbortController();
			recording = scope;
			const signal = AbortSignal.any([life.signal, owner, scope.signal]);
			const cancel = () => {
				if (!signal.aborted) {
					scope.abort();
					lost();
				}
			};
			signal.addEventListener(
				"abort",
				() => {
					if (recording === scope) recording = undefined;
					if (!owner.aborted && !scope.signal.aborted) lost();
				},
				{ once: true },
			);
			document.addEventListener(
				"visibilitychange",
				() => {
					if (document.hidden) cancel();
				},
				{ signal },
			);
			navigator.mediaDevices?.addEventListener?.("devicechange", cancel, { signal });
			try {
				const session = await capture(signal, cancel, id, frame);
				signal.throwIfAborted();
				return {
					...session,
					drop: () => scope.abort(),
					stop: async () => {
						try {
							signal.throwIfAborted();
							if (!live()) throw new DOMException("Voice unavailable", "InvalidStateError");
							return await session.stop();
						} finally {
							scope.abort();
						}
					},
				};
			} catch (error) {
				scope.abort();
				throw error;
			}
		},
		openDuplex(owner) {
			if (recording) throw new DOMException("Voice unavailable", "InvalidStateError");
			if (!live() || !(owner instanceof AbortSignal) || owner.aborted || (active && !active.aborted))
				throw new DOMException("Voice unavailable", "InvalidStateError");
			const scope = new AbortController();
			const signal = AbortSignal.any([life.signal, owner, scope.signal]);
			active = signal;
			driver?.voice(signal);
			try {
				const ongoing = () => live() || (independent === signal && valid());
				duplex = createDuplex(signal, voiceSystem(signal, ongoing, mix, begin, devices));
				signal.addEventListener(
					"abort",
					() => {
						if (active !== signal) return;
						monitor = undefined;
						duplex = undefined;
						if (open && continuity.state === "held") revoke?.();
					},
					{ once: true },
				);
				return duplex;
			} catch (error) {
				scope.abort();
				throw error;
			}
		},
	};
	const provider: ProviderPort = { provider: (key) => (key === providerKey && valid() ? participant : undefined) };
	const client: ClientPort = {
		driver(key, permission) {
			const signal = bind(key, permission);
			if (!signal) return;
			driver = createDriver(signal, valid, mix, devices, undefined, continuity);
			if (active && !active.aborted) driver.voice(active);
			return driver.client;
		},
		client: (key, receiver, permission) => bind(key, permission, receiver),
		pcm: (key, receiver, permission) => bind(key, permission, undefined, receiver),
	};
	function hold(loss: "page" | "speech" = "page") {
		if (recording) return false;
		const source = monitor,
			renderer = driver,
			voice = duplex;
		previews.abort();
		previews = new AbortController();
		if (loss === "page" && active && voice && source?.pageIndependent?.()) {
			const owner = active;
			return gap.hold(
				{
					check: () => valid() && !owner.aborted && source === monitor && renderer === driver && voice === duplex,
					hold() {
						independent = owner;
						return renderer?.quarantine(true, "music") ?? true;
					},
					verify: async () => true,
					release() {
						independent = undefined;
						if (renderer && !renderer.quarantine(false, "music")) throw Error("Player lost");
					},
				},
				"page",
			);
		}
		if (renderer && !voice && !monitor && (!active || active.aborted)) {
			return gap.hold({
				check: () => valid() && renderer === driver && !duplex,
				hold: () => renderer.quarantine(true),
				verify: async () => true,
				release() {
					if (!renderer.quarantine(false)) throw Error("Player lost");
				},
			});
		}
		if (!source || !renderer || !voice || !valid() || !active || active.aborted) {
			diag("audio.hold.unavailable");
			return false;
		}
		const life = new AbortController();
		const signal = AbortSignal.any([life.signal, active]);
		let session: ReturnType<typeof voice.quarantine>;
		const held = gap.hold({
			check: () =>
				valid() &&
				source === monitor &&
				renderer === driver &&
				voice === duplex &&
				!signal.aborted &&
				source.check() &&
				(!session || session.check()),
			hold() {
				session = voice.quarantine(signal, () => revoke?.());
				if (!session) return false;
				if (!renderer.quarantine(true)) {
					diag("audio.hold.renderer");
					return false;
				}
				return source.hold();
			},
			verify: (signal) => source.verify(signal),
			release() {
				if (!renderer.quarantine(false)) throw Error("Lease lost");
				life.abort();
				session?.release();
				source.release();
			},
		});
		diag(held ? "audio.hold.accepted" : "audio.hold.rejected");
		return held;
	}
	return {
		provider,
		client,
		continuity,
		hold,
		interrupt: () => gap.interrupt(),
		reconnect: (fresh: () => Promise<boolean>) => gap.reconnect(fresh),
		close() {
			open = false;
			gap.close();
			life.abort();
			disconnect();
			files.dispose();
			frames.dispose();
		},
	};
}
