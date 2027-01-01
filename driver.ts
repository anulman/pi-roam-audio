import { VoiceBackground } from "./background.ts";
import { gapLifetimeMs } from "./continuity.ts";
import type { OutputLease, StartRequest } from "./contract.web.ts";
import { NativeControls } from "./controls.ts";
import { type DeviceHub, isIOS } from "./devices.ts";
import { diag, diagnosticsActive, refill, samplePending } from "./diagnostics.ts";
import type {
	Driver,
	DriverCommand,
	DriverEventName,
	Item,
	MediaFile,
	Selection,
	Snapshot,
} from "./driver-contract.ts";
import { sessionInterrupted, systemPaused } from "./hold.ts";
import { UnsupportedStream } from "./mse.ts";
import { acceptsCompressed } from "./mse-compressed.ts";
import { acceptsFlac } from "./mse-flac.ts";
import { acceptsWave } from "./mse-wave.ts";
import { PreparedAudio } from "./prime.ts";
import { supportedRate } from "./rate.ts";
import { liveStart, session, startRequests } from "./request.ts";
import { listeners } from "./session-client.ts";
import { position } from "./session-clock.ts";

import type { AudioMix } from "./system.ts";
import { type MediaInput, Top } from "./top.ts";
import { prepareBackground } from "./voice-bed.ts";

type VoiceLease = {
	background: VoiceBackground;
	idle?: (defer: boolean) => void;
	stoppedMusic?: boolean;
	pausedBeforeBed?: boolean;
	lease: AbortController;
	muted?: () => AbortSignal | undefined;
	mutedSession?: () => object | undefined;
};
type Policy = Extract<DriverCommand, { type: "configure" }>;
type Output = {
	element: HTMLAudioElement;
	shared?: {
		context: AudioContext;
		gain?: GainNode;
		target: number;
		requests: ReturnType<typeof startRequests>;
		primerPaused: boolean;
	};
};
type Switch = { pending: AbortController; token: StartRequest };
type Track = {
	key: object;
	items: Selection;
	stream: AbortController;
	phase: Exclude<Snapshot["phase"], "idle" | "buffering">;
	reason?: string;
	started?: AbortSignal;
	restoring?: boolean;
	parked?: boolean;
	native?: boolean;
	position: number;
	duration: number;
};
const phases: Partial<Record<Snapshot["phase"], DriverEventName>> = {
	playing: "play",
	paused: "pause",
	suspended: "suspend",
	error: "error",
	ended: "ended",
	idle: "stop",
};
const visible = () => document.visibilityState === "visible";
const interrupted = (ctx?: AudioContext) => sessionInterrupted() || String(ctx?.state) === "interrupted";
const activeGesture = () => visible() && navigator.userActivation?.isActive !== false;

function reportCanceledStart(element: HTMLAudioElement) {
	diag("audio.request-start.canceled");
	if (element.paused) diag("audio.start.native-paused");
	if (element.seeking) diag("audio.start.seeking");
	if (element.played?.length) diag("audio.start.played-range");
	if (element.readyState < 2) diag("audio.start.no-data");
	else if (element.readyState === 2) diag("audio.start.current-only");
	else diag("audio.start.future-data");
	const ranges = element.buffered;
	const time = element.currentTime;
	for (let i = 0; i < ranges?.length; i++) {
		if (ranges.start(i) > time) return diag("audio.start.gap");
		if (ranges.end(i) > time) return diag("audio.start.covered");
	}
	diag("audio.start.empty");
}

export function createDriver(
	signal: AbortSignal,
	current: () => boolean,
	mix: AudioMix,
	devices?: DeviceHub,
	top = Top.create(),
	continuity?: Driver["continuity"],
) {
	const player = new Transport(signal, current, mix, top, devices);
	const client = Object.assign(player.events, {
		position,
		acceptsFlac,
		acceptsWave,
		acceptsCompressed: async (file: MediaFile, stop: AbortSignal) => {
			const live = () => !signal.aborted && current() && (!continuity || continuity.state === "live");
			return live() && (await acceptsCompressed(file, AbortSignal.any([signal, stop]))) && live();
		},
		preparedRoute: () => player.preparedRoute(),
		voiceOutput: () => (continuity && continuity.state !== "live" ? "held" : player.voiceOutput()),
		listen: listeners(player, () => !signal.aborted && current()),
		...(devices
			? {
					devices: devices.client(
						signal,
						() => current() && (!continuity || continuity.state === "live"),
						() => player.prepare(),
					),
				}
			: {}),
		continuity,
		signal,
		supports: (mime: string, source: "blob" | "range") => top?.supports(mime, source) ?? false,
		snapshot: () => player.snapshot(),
		continueAfterGap: (id: string) => player.continueAfterGap(id),
		dispatch: (command: DriverCommand) => player.dispatch(command),
	}) as Driver;
	return {
		client,
		voice: (owner: AbortSignal) => player.voice(owner),
		begin: () => player.begin(),
		prepareBackground: () => player.prepareBackground(),
		quarantine: (held: boolean, scope: "music" | "all" = "all") => player.quarantine(held, scope),
	};
}

class Transport {
	readonly events = new EventTarget();
	#live: () => boolean;
	readonly #top?: Top;
	readonly #mix: AudioMix;

	#voice?: VoiceLease;
	#solo?: OutputLease;
	#controls = new NativeControls();
	#policy: Policy = { type: "configure", shared: false, lock: false, quiet: false, duck: false };
	#output?: Output;
	#track?: Track;
	#pending?: AbortController;
	#continuation?: { track: Track; proof: object };
	#lease?: AbortController;
	#return?: { track: Track; session: ReturnType<typeof session>; mode?: string; timely: () => boolean };
	readonly #devices?: DeviceHub;
	constructor(signal: AbortSignal, current: () => boolean, mix: AudioMix, top?: Top, devices?: DeviceHub) {
		this.#devices = devices;
		this.#mix = mix;
		this.#top = top;
		this.#live = () => !signal.aborted && !!top && !top.signal.aborted && current();
		top?.signal.addEventListener(
			"abort",
			() => {
				this.#release();
			},
			{ once: true },
		);
		signal.addEventListener("abort", () => top?.dispose(), { once: true });
		window.addEventListener("pagehide", () => top?.dispose(), { signal, once: true });
	}
	switchFrom() {
		const track = this.#track,
			output = this.#output;
		if (
			!track?.started ||
			track.phase !== "playing" ||
			track.stream.signal.aborted ||
			!output ||
			this.#held ||
			this.#frozen ||
			!this.#live() ||
			!visible() ||
			systemPaused()
		)
			return;
		const { element, shared } = output;
		if (
			element.paused ||
			element.ended ||
			element.error ||
			!supportedRate(element.playbackRate) ||
			(shared && shared.context.state !== "running") ||
			track.items.current.available?.() === false
		)
			return;
		return track.started;
	}
	#rate = 1;
	#setRate(element: HTMLAudioElement, rate: number) {
		try {
			if (element.playbackRate !== rate) element.playbackRate = rate;
			return Math.abs(element.playbackRate - rate) < 0.000001;
		} catch {
			return false;
		}
	}
	#frozen?: { track: Track; valid(): boolean; finish(): boolean };
	#freeze(track: Track, output: Output) {
		const { element, shared } = output;
		const device = session();
		const mode = device?.type;
		const current = track.items.current;
		const available = () =>
			this.#controls.owns(track.key) &&
			!element.paused &&
			!element.ended &&
			!element.seeking &&
			!element.error &&
			!systemPaused() &&
			session() === device &&
			device?.type === mode &&
			(!device?.state || device.state === "active") &&
			(!shared || shared.context.state === "running");
		if (
			track.phase !== "playing" ||
			!track.started ||
			!current.available ||
			!supportedRate(element.playbackRate) ||
			Math.abs(element.playbackRate - this.#rate) >= 0.000001 ||
			!available()
		)
			return false;
		try {
			element.playbackRate = 0;
		} catch {
			return false;
		}
		if (element.playbackRate !== 0) return false;
		const watch = new AbortController();
		const { signal } = watch;
		const cancel = () => this.#pause("paused");
		const timeout = setTimeout(cancel, gapLifetimeMs);
		const until = Date.now() + gapLifetimeMs;
		this.#frozen = {
			track,
			valid: () =>
				Date.now() < until &&
				this.#track === track &&
				this.#output === output &&
				track.items.current === current &&
				!track.stream.signal.aborted &&
				element.playbackRate === 0 &&
				available(),
			finish: () => {
				clearTimeout(timeout);
				watch.abort();
				return this.#setRate(element, this.#rate);
			},
		};
		device?.addEventListener?.("statechange", cancel, { signal });
		shared?.context.addEventListener("statechange", cancel, { signal });
		for (const event of ["pause", "seeking", "ended"]) element.addEventListener(event, cancel, { signal });
		element.addEventListener(
			"ratechange",
			() => {
				if (element.playbackRate !== 0) cancel();
			},
			{ signal },
		);
		this.#emit();
		return true;
	}
	continueAfterGap(id: string) {
		const frozen = this.#frozen;
		if (!frozen || this.#held || !this.#live() || frozen.track.items.current.id !== id) return;
		if (!frozen.valid() || !frozen.track.items.current.available?.()) return void this.#pause("paused");
		this.#frozen = undefined;
		if (!frozen.finish()) {
			this.#pause("paused");
			this.#top?.queue?.quarantine(false);
			return;
		}
		this.#top?.queue?.quarantine(false);
		this.#top?.queue?.playing(true);
		this.#emit();
	}
	#held = false;
	quarantine(held: boolean, scope: "music" | "all") {
		const liveVoice = scope === "music";
		if (liveVoice && (!this.#track || this.#track.parked || !this.#output)) {
			this.#held = held;
			return true;
		}
		const idle = this.#solo?.idle;
		if (idle && !idle.aborted && !this.#track && this.#policy.idleVoice && !this.#policy.shared) {
			this.#held = held;
			return true;
		}
		const output = this.#output;
		if (liveVoice && held && (this.#pending || this.#track?.restoring)) this.#pause("paused");
		if (!output || (!liveVoice && (this.#pending || this.#track?.restoring))) return false;
		if (this.#voice && !liveVoice && (!output.shared || !this.#voice.mutedSession?.())) return false;
		if (!this.#voice && held && !this.#track) return false;
		if (held && !liveVoice) this.#voice?.background.stop();
		this.#held = held;
		if (held || !this.#frozen) this.#top?.queue?.quarantine(held);
		if (held) {
			this.#return = undefined;
			if (this.#track && !this.#frozen && this.#freeze(this.#track, output)) return true;
			if (!this.#continuation || !output.element.paused) this.#pause("paused");
		} else if (!this.#frozen && !output.element.paused) this.#pause("paused");
		return true;
	}
	preparedRoute() {
		const shared = this.#output?.shared;
		if (shared && this.#top?.queue?.inline) return shared.gain ? "blob" : "range";
	}
	snapshot(): Snapshot {
		const item = this.#track;
		const context = this.#output?.shared?.context;
		const route = this.#voice && this.preparedRoute();
		return Object.freeze({
			id: item?.items.current.id,
			phase: this.#frozen ? "buffering" : (item?.phase ?? "idle"),
			rate: this.#rate,
			reason: this.#frozen ? "network" : item?.reason,
			position: item?.position ?? 0,
			duration: item?.duration ?? 0,
			seekable: !this.#frozen && !!item && item.duration > 0 && !item.stream.signal.aborted,
			prepared: !!this.#voice && this.#live() && context?.state === "running" && !sessionInterrupted(),
			...(route ? { route } : {}),
			gain: context?.state === "running" ? this.#output?.shared?.target : undefined,
		});
	}
	#announce(type: DriverEventName, detail = this.snapshot()) {
		this.events.dispatchEvent(new CustomEvent(type, { detail }));
	}
	#last: Snapshot = { phase: "idle", prepared: false, position: 0, duration: 0, seekable: false };
	#emit(transfer = false) {
		const track = this.#track;
		const el = this.#output?.element;
		if (track?.phase === "playing" && el && el.readyState > 0 && Number.isFinite(el.currentTime))
			track.position = el.currentTime;
		const s = this.snapshot();
		const view = this.#output?.element.ownerDocument.defaultView;
		if (view && track && this.#policy.lock && !track.stream.signal.aborted) {
			const { title, filename, artist, album } = track.items.current;
			this.#controls.update(
				{
					key: track.key,
					title,
					filename,
					artist,
					album,
					duration: s.duration,
					position: s.position,
					playing: s.phase === "playing" || s.phase === "buffering",
					rate: s.rate,
					seekable: s.seekable,
				},
				this.#action,
				view,
				transfer,
			);
		} else this.#controls.dispose();
		const output = this.#output;
		const recovery = !!this.#devices?.requiresSpeaker && track?.phase !== "playing";
		this.#devices?.renderer(
			output && (recovery || track?.phase === "playing")
				? {
						key: recovery ? output : track!.key,
						recovery,
						element: output.element,
						shared: !!output.shared?.gain,
						context: output.shared?.context,
						current: () =>
							this.#live() &&
							this.#output === output &&
							(recovery ||
								(this.#track === track && track?.phase === "playing" && !track.stream.signal.aborted)),
					}
				: undefined,
		);
		const previous = this.#last;
		this.#last = s;
		this.#announce("change", s);
		const announce = (name: DriverEventName) => {
			if (this.#last === s) this.#announce(name, s);
		};
		if (s.id && previous.id !== s.id) announce("sourcechange");
		if (!previous.prepared && s.prepared) announce("ready");
		const event = phases[s.phase];
		if (event && s.phase !== previous.phase && !(event === "play" && previous.phase === "buffering")) announce(event);
	}
	#phase(track: Track, phase: Track["phase"], reason?: string, transfer = false) {
		if (track !== this.#track) return;
		if (phase !== track.phase) diag(`audio.driver.${phase}`);
		track.phase = phase;
		this.#top?.queue?.playing(phase === "playing");
		track.reason = reason;
		this.#emit(transfer);
		if (this.#track === track && (phase === "paused" || phase === "ended" || phase === "error"))
			this.#voice?.idle?.(true);
	}
	#cancel() {
		if (this.#frozen) {
			const held = this.#frozen;
			this.#frozen = undefined;
			this.#output?.element.pause();
			held.finish();
			if (!this.#held) this.#top?.queue?.quarantine(false);
		}
		this.#continuation = undefined;
		this.#return = undefined;
		const pending = this.#pending;
		this.#pending = undefined;
		pending?.abort();
	}
	#stop(next?: Selection) {
		if (this.#track && !next && this.#voice) this.#voice.stoppedMusic = true;
		const shared = this.#output?.shared;
		const pausedHere = this.#voice?.background.stop();
		if (pausedHere && next && shared) shared.primerPaused = true;
		this.#top?.queue?.select(next);
		const track = this.#track;
		this.#track = undefined;
		this.#cancel();
		this.#controls.dispose();
		track?.stream.abort();
		const element = this.#output?.element;
		if (element) {
			if (!this.#switching || !element.paused) element.pause();
			element.removeAttribute("src");
			element.load();
		}
	}
	#release() {
		this.#stop();
		this.#output = undefined;
		this.#top?.queue?.level(1);
		this.#top?.queue?.voice(false);
		const lease = this.#lease;
		this.#lease = undefined;
		this.#voice?.lease.abort();
		this.#voice = undefined;
		lease?.abort();

		diag("audio.revoke");
		this.#emit();
	}
	#level() {
		const shared = this.#output?.shared;
		if (!shared) return;
		const lower = !!this.#voice && this.#policy.duck && this.#policy.quiet;
		shared.gain?.gain.setTargetAtTime(lower ? 0.2 : 1, shared.context.currentTime, lower ? 0.012 : 0.085);
		shared.target = lower ? 0.2 : 1;
		if (!shared.gain) this.#top?.queue?.level(shared.target);
		diag(lower ? "audio.duck" : "audio.rise");
		this.#sampleClock();
	}
	#sampleClock() {
		if (!diagnosticsActive()) return;
		const track = this.#track;
		const el = this.#output?.element;
		if (!el || track?.phase !== "playing" || el.paused || el.seeking || track.stream.signal.aborted) return;
		samplePending();
		if (el.playbackRate === 0) return diag("audio.clock.rate-zero");
		if (el.currentTime > track.position) return diag("audio.clock.ahead-of-snapshot");
		const ranges = el.buffered;
		for (let i = 0; i < ranges?.length; i++) {
			if (ranges.start(i) > el.currentTime) return diag("audio.clock.same-gap");
			if (ranges.end(i) > el.currentTime) return diag("audio.clock.same-buffered");
		}
		diag("audio.clock.same-empty");
	}
	#duplex?: AbortSignal;
	#voiceChanged = () =>
		queueMicrotask(() => {
			if (this.#live()) this.#announce("change");
		});
	voice(owner: AbortSignal) {
		this.#duplex = owner;
		owner.addEventListener("abort", this.#voiceChanged, { once: true, signal: this.#top?.signal });
		this.#voiceChanged();
	}
	voiceOutput() {
		if (!this.#live() || this.#held) return "held";
		const idle = this.#solo?.idle;
		if (idle && !idle.aborted) return "solo";
		if (this.#voice)
			return this.#output?.shared?.context.state === "running" && !sessionInterrupted() ? "shared" : "pending";
		return this.#duplex && !this.#duplex.aborted ? "pending" : "idle";
	}
	prepareBackground() {
		if (
			!this.#live() ||
			this.#policy.shared ||
			!this.#policy.idleVoice ||
			this.#voice ||
			this.#track ||
			this.#held ||
			!this.#top
		)
			return;
		this.#solo?.cancel();
		this.#solo = prepareBackground(this.#top.signal);
		this.#solo?.idle?.addEventListener("abort", this.#voiceChanged, { once: true, signal: this.#top.signal });
		this.#voiceChanged();
		return this.#solo;
	}
	#beforeResume(context: AudioContext, explicit: boolean) {
		if (interrupted(context)) return false;
		if (explicit) return visible();
		if (context.state === "running") return true;
		return (
			visible() &&
			context.state === "suspended" &&
			!this.#pending &&
			!this.#continuation &&
			!this.#return &&
			(!this.#track || this.#track.parked || (this.#track.phase === "paused" && !!this.#output?.element.paused))
		);
	}
	begin(): OutputLease | undefined {
		if (!this.#live() || !activeGesture() || !this.#policy.shared || this.#voice || sessionInterrupted()) return;
		const voice: VoiceLease = { background: new VoiceBackground(), lease: new AbortController() };
		const retained = this.#output?.shared;
		const direct = this.#track && !retained ? this.#output : undefined;
		const element = this.#output?.element ?? this.#top?.createAudio();
		if (!element) {
			diag("audio.prepare.frame-miss");
			return;
		}
		this.#voice = voice;
		this.#top?.queue?.voice(true);
		let onBound: (() => void) | undefined;
		const background: NonNullable<OutputLease["background"]> = (interval, current, handback) => {
			const shared = this.#output?.shared;
			if (!isIOS() || interval.aborted || this.#held || !this.#live() || this.#voice !== voice) return;
			if (!shared) {
				onBound = () => background(interval, current, handback);
				return;
			}
			const route = session();
			const owner = AbortSignal.any([interval, voice.lease.signal]);
			const valid = () =>
				!owner.aborted &&
				this.#live() &&
				!this.#held &&
				this.#voice === voice &&
				current() &&
				session() === route &&
				(route?.state === undefined || route.state === "active") &&
				shared.context.state === "running";
			let timer: ReturnType<typeof setTimeout> | undefined;
			const cancel = () => {
				clearTimeout(timer);
				if (voice.idle === idle) voice.idle = undefined;
			};
			const check = () => {
				if (!valid()) cancel();
			};
			const idle = (defer: boolean) => {
				clearTimeout(timer);
				let track = this.#track;
				const start = () => {
					if (
						voice.idle !== idle ||
						!voice.background.available ||
						!valid() ||
						this.#track !== track ||
						this.#pending ||
						this.#continuation ||
						this.#frozen ||
						!element.paused ||
						element.muted ||
						element.loop
					)
						return;
					const media = element.ownerDocument.defaultView?.navigator.mediaSession;
					if (track) {
						if (track.phase !== "paused" && track.phase !== "ended" && track.phase !== "error") return;
						if (track.reason === "denied" || track.reason === "hidden-denied") return;

						if (media?.metadata && !this.#controls.owns(track.key)) return;
					} else if (media?.metadata) return;
					const returning = !!track || !!voice.stoppedMusic;
					voice.pausedBeforeBed = returning && media?.playbackState === "paused";
					handback?.();
					if (!valid() || this.#track !== track) return;
					if (track && !track.parked) {
						// Keep the occurrence (including lock-screen control identity), never the old stream's callbacks.
						const old = track;
						track = this.#track = {
							...old,
							parked: true,
							started: undefined,
							restoring: false,
							stream: old.phase === "error" ? old.stream : new AbortController(),
						};
						old.stream.abort();
						if (this.#track !== track) return;
						element.removeAttribute("src");
						element.load();
						diag("audio.stream.release");
					}
					const parked = track;
					const item = parked?.items.current;
					const started = voice.background.start(
						element,
						shared.context,
						owner,
						() => this.#track === parked && valid() && (!media?.metadata || this.#controls.owns(parked?.key)),
						(signal, playing) => {
							if (!parked || parked.phase !== "paused") return;
							this.#controls.pauseDuring(parked.key, signal, () => {
								if (playing() && parked.parked && parked.phase === "paused" && parked.items.current === item)
									this.dispatch({ type: "play" });
							});
						},
					);
					if (started) shared.primerPaused = false;
				};
				// Let queued Next, a split replacement, or a native interruption take precedence.
				if (defer) timer = setTimeout(start, 0);
				else start();
			};
			if (!valid()) return;
			owner.addEventListener("abort", cancel, { once: true });
			route?.addEventListener?.("statechange", check, { signal: owner });
			shared.context.addEventListener("statechange", check, { signal: owner });
			voice.idle = idle;
			idle(false);
		};
		const detach = () => {
			if (this.#voice !== voice) return;
			this.#output?.shared?.requests.cancel();
			if (this.#continuation) this.#pause("paused");
			this.#voice = undefined;
			voice.lease.abort();
			if (!this.#track || this.#track.stream.signal.aborted) return this.#release();
			if (!this.#output?.shared) {
				this.#lease?.abort();
				this.#lease = undefined;
			}
			this.#return = undefined;
			this.#level();
			this.#top?.queue?.voice(false);
			this.#emit();
		};
		if (retained) {
			return {
				background,
				cancel: detach,
				attached: () => (this.#voice === voice ? voice.lease.signal : undefined),
				beforeResume: (explicit) => this.#beforeResume(retained.context, explicit),
				attach: (context, proof, mutedSession) => {
					if (context !== retained.context || !this.#live() || !visible() || this.#voice !== voice)
						return detach();
					this.#level();
					this.#emit();
					voice.muted = proof;
					voice.mutedSession = mutedSession;
				},
			};
		}
		if (!direct) this.#output = undefined;
		const lease = new AbortController();
		this.#lease = lease;
		const { signal } = lease;
		let context: AudioContext | undefined;
		let bound = false;
		let firstRunning = false;
		let interruptedOwner: object | undefined;
		const cancel = () => {
			if (this.#lease === lease) this.#release();
		};
		const bind = () => {
			if (signal.aborted || bound || !context || (primer && !primer.primed) || !firstRunning) return;
			if (!visible() || interrupted(context) || context.state !== "running" || !this.#live()) return cancel();
			const primerPaused = primer?.claimPause() ?? false;
			if (primer && !primer.take()) return cancel();
			try {
				if (!direct) {
					element.removeAttribute("src");
					element.load();
				}
				this.#mix.retain(context, signal);
				let gain: GainNode | undefined;
				const native = this.#track?.native ?? !this.#policy.ranges;
				if (native || !this.#top?.queue?.inline) {
					if (direct && this.#devices?.outputBlocked(context)) return detach();
					const node = context.createGain();
					gain = node;
					const source = context.createMediaElementSource(element);
					signal.addEventListener(
						"abort",
						() => {
							source.disconnect();
							node.disconnect();
							diag("audio.native-cut");
						},
						{ once: true },
					);
					source.connect(node);
					node.connect(context.destination);
				}
				const requests = startRequests(
					context,
					() => !signal.aborted && !!this.#voice && this.#live(),
					() => this.#voice?.muted?.(),
				);
				bound = true;
				this.#output = { element, shared: { context, gain, target: 1, requests, primerPaused } };
				this.#level();
				diag("audio.bind-native");
				this.#emit();
				onBound?.();
				onBound = undefined;
			} catch {
				diag("audio.native-denied.graph");
				cancel();
			}
		};
		const primer = direct ? undefined : new PreparedAudio(element, bind, cancel);
		signal.addEventListener("abort", () => primer?.dispose(), { once: true });
		const state = (event?: Event) => {
			if (!context || signal.aborted) return;
			if (event && diagnosticsActive()) {
				if (event.target === context) diag("audio.context.change");
				else {
					const current = session();
					const state = current?.state;
					const type = current?.type;
					if (state === "active" || state === "inactive" || state === "interrupted")
						diag(`audio.session.${state}`);
					else diag("audio.session.unknown");
					diag(
						type === "play-and-record"
							? "audio.session.duplex"
							: type === "playback"
								? "audio.session.playback"
								: "audio.session.other",
					);
				}
			}
			const running = context.state === "running";
			const hard = interrupted(context);
			diag(
				hard
					? "audio.lease.interrupted"
					: running
						? "audio.lease.running"
						: context.state === "closed"
							? "audio.lease.closed"
							: "audio.lease.suspended",
			);
			if (!this.#live() || context.state === "closed") return cancel();
			const proof = this.#voice?.mutedSession?.();
			if (interruptedOwner && (interruptedOwner !== proof || session()?.state === "inactive")) {
				diag("audio.handoff.lost");
				return cancel();
			}
			if (this.#continuation && !this.#controls.owns(this.#continuation.track.key)) this.#pause("paused");
			if (hard) {
				this.#return = undefined;
				if (!bound || !proof || this.#pending) {
					diag("audio.handoff.ineligible");
					return cancel();
				}
				interruptedOwner = proof;
				const track = this.#track;
				if (track?.phase === "playing") {
					if (!this.#controls.owns(track.key)) {
						this.#pause("paused");
						return;
					}
					diag("audio.handoff.held");
					this.#continuation = { track, proof };
					this.#phase(track, "suspended");
				} else this.#emit();
				return;
			}
			const returning = interruptedOwner && event?.target === session() && session()?.state === "active";
			interruptedOwner = undefined;
			if (!running && returning && this.#continuation && element.paused) {
				diag("audio.handoff.wait-clock");
				this.#emit();
				return;
			}
			if (!running) {
				if (!bound) {
					if (firstRunning) cancel();
					return;
				}
				if (this.#track) {
					if (this.#track.phase !== "paused") this.#pause("suspended");
				} else if (proof) this.#emit();
				else cancel();
				return;
			}
			if (!firstRunning) {
				firstRunning = true;
				diag("audio.first-running");
			}
			if (!bound) return bind();
			if (this.#continuation && !element.paused) {
				this.#nativeReturn(this.#continuation.track, element);
				return;
			}
			const intent = this.#return;
			this.#return = undefined;
			if (
				intent?.timely() &&
				this.#track === intent.track &&
				this.#controls.owns(intent.track.key) &&
				intent.session === session() &&
				intent.mode === session()?.type &&
				this.#policy.lock &&
				(session()?.state === undefined || session()?.state === "active")
			) {
				this.#play(intent.track, false);
				return;
			}
			this.#emit();
		};
		document.addEventListener(
			"visibilitychange",
			() => {
				this.#return = undefined;
				diag(visible() ? "audio.hide.return" : "audio.hide");
				if (!bound && !visible()) detach();
				else if (bound && this.#track?.phase === "playing") {
					this.#sampleClock();
					this.#emit();
				}
			},
			{ signal },
		);
		return {
			background,
			cancel: detach,
			attached: () => (context && this.#voice === voice ? voice.lease.signal : undefined),
			beforeResume: (explicit) => !context || signal.aborted || this.#beforeResume(context, explicit),
			attach: (ctx, proof, mutedSession) => {
				if (signal.aborted || context) return;
				if (!visible() || !this.#live()) return detach();
				context = ctx;
				voice.muted = proof;
				voice.mutedSession = mutedSession;

				context.addEventListener("statechange", state, { signal });
				session()?.addEventListener?.(
					"statechange",
					(event) => {
						this.#return = undefined;
						state(event);
					},
					{ signal },
				);
				diag("audio.attach");
				state();
			},
		};
	}
	#pause(phase: "paused" | "suspended") {
		const track = this.#track;
		if (!track || track.stream.signal.aborted) return false;
		if (track.parked) return true;
		const cancelLoad = this.#pending && !track.started;
		this.#cancel();
		const audio = this.#output?.element;
		audio?.pause();
		if (!track.restoring && audio && audio.readyState > 0 && Number.isFinite(audio.currentTime))
			track.position = audio.currentTime;
		if (cancelLoad && audio && (audio.srcObject || audio.src)) {
			track.stream.abort();
			audio.removeAttribute("src");
			audio.load();
			diag("audio.stream.release");
			this.#track = { ...track, duration: 0, stream: new AbortController() };
			this.#phase(this.#track, phase);
		} else this.#phase(track, phase);
		return true;
	}
	#fail(track: Track, reason: string) {
		if (this.#track !== track || track.stream.signal.aborted) return;
		if (reason === "stream") diag("audio.stream.fail");
		if (reason === "unsupported") diag("audio.stream.unsupported");
		if (reason === "denied" || reason === "media") diag(`audio.driver.${reason}`);
		this.#cancel();
		track.stream.abort();
		this.#output?.element.pause();
		this.#phase(track, "error", reason);
	}
	#speakerBlocked() {
		const output = this.#output;
		return this.#devices?.outputBlocked(output?.shared?.gain ? output.shared.context : output?.element);
	}
	#play(track: Track, first: boolean, transfer = false, handoff?: Switch) {
		const output = this.#output;
		if (
			this.#held ||
			track.items.current.available?.() === false ||
			!output ||
			track.stream.signal.aborted ||
			!this.#live() ||
			interrupted(output.shared?.context)
		)
			return false;
		const { element, shared } = output;
		if (shared && shared.context.state !== "running") return false;
		if (this.#speakerBlocked()) return false;
		if (this.#pending || track.phase === "playing") return true;
		if (track.parked) {
			this.#voice?.background.stop();
			track.parked = false;
			if (track.phase === "ended") track.position = 0;
		}
		const pending = handoff?.pending ?? new AbortController();
		this.#pending = pending;
		const signal = pending.signal;
		let speaker: Promise<() => void> | undefined;
		try {
			const foreground = visible();
			const guard = first && !foreground;
			if (guard && !handoff) diag("audio.request-start");
			const token =
				handoff?.token ??
				(guard && shared
					? shared.requests.requestStart(
							signal,
							shared.primerPaused,
							element.ownerDocument.defaultView ?? undefined,
						)
					: undefined);
			if (guard && !token) {
				diag("audio.request-start.denied");
				this.#fail(track, "hidden-denied");
				return false;
			}
			if (shared) shared.primerPaused = false;
			token?.signal.addEventListener(
				"abort",
				() => {
					if (this.#pending !== pending) return;
					try {
						if (diagnosticsActive()) reportCanceledStart(element);
					} finally {
						this.#pause("paused");
					}
				},
				{ once: true, signal },
			);
			speaker = this.#devices?.restoringOutput?.(shared?.gain ? shared.context : element, signal);
			const attached = element.srcObject || element.src;
			let restore = !attached && this.#top?.queue && !track.items.current.blob ? track.position : 0;
			track.restoring = restore > 0;
			const opening = new AbortController();
			const abort = () => opening.abort();
			const start = (url?: MediaInput) => {
				signal.removeEventListener("abort", abort);
				if (
					this.#pending !== pending ||
					!this.#live() ||
					track.items.current.available?.() === false ||
					track.stream.signal.aborted ||
					this.#track !== track ||
					interrupted(shared?.context) ||
					(shared && shared.context.state !== "running") ||
					(foreground && !visible())
				)
					throw Error();
				if (token) {
					if (!shared?.requests.prepared(signal, token)) throw Error();
					diag("audio.use-prepared");
				}
				if (url) {
					this.#listen(track, element, url);
					if (typeof url === "string") element.src = url;
					if (track.position > 0 && !restore) element.currentTime = track.position;
				}
				if (!this.#setRate(element, this.#rate)) throw Error("Playback rate unavailable");
				if (this.#speakerBlocked()) throw Error();
				diag("audio.start.invoke");
				return element.play();
			};
			signal.addEventListener("abort", abort, { once: true });
			const lifetime = AbortSignal.any([track.stream.signal, opening.signal]);
			const item = track.items.current;
			const load = (resolved?: number | Blob) => {
				lifetime.throwIfAborted();
				const native = resolved instanceof Blob;
				const file = native
					? { ...item, size: resolved.size, blob: () => resolved }
					: resolved
						? { ...item, size: resolved }
						: item;
				track.native = !!file.blob;
				if (track.native) {
					restore = 0;
					track.restoring = false;
				}
				if (this.preparedRoute() && (this.preparedRoute() === "blob") !== track.native)
					throw new UnsupportedStream();
				return this.#top!.open(
					file,
					lifetime,
					element,
					() => this.#fail(track, "stream"),
					(stage) => {
						if (this.#pending !== pending || this.#track !== track) return;
						diag(`audio.stream.${stage}`);
						track.reason = stage;
						this.#emit();
					},
					restore,
				);
			};
			const open = attached
				? undefined
				: item.resolve
					? item.resolve(lifetime, this.preparedRoute(), acceptsFlac).then(load)
					: load();
			if (!attached && !open) throw Error();
			if (handoff && (speaker || open instanceof Promise)) {
				void Promise.resolve(open).catch(() => {});
				throw Error();
			}
			const promise = speaker
				? Promise.all([open, speaker]).then(([url, check]) => {
						check();
						return start(url);
					})
				: open instanceof Promise
					? open.then(start)
					: start(open);
			if (open) diag("audio.stream.open");
			this.#phase(track, "loading", open && !track.items.current.blob ? "opening" : undefined, transfer);
			void promise.then(
				() => {
					if (this.#pending !== pending) return;
					diag("audio.start.resolved");
					if (
						!this.#live() ||
						interrupted(shared?.context) ||
						element.paused ||
						(shared && shared.context.state !== "running") ||
						(token && !token.finish())
					) {
						this.#pause("paused");
						return;
					}
					this.#pending = undefined;
					track.restoring = false;
					track.started = signal;
					this.#phase(track, "playing");
				},
				(error) => {
					if (this.#pending === pending)
						this.#fail(
							track,
							error instanceof UnsupportedStream
								? "unsupported"
								: item.resolve && !(element.srcObject || element.src)
									? "stream"
									: "denied",
						);
				},
			);
			return true;
		} catch (error) {
			void speaker?.catch(() => {});
			this.#fail(track, error instanceof UnsupportedStream ? "unsupported" : "unavailable");
			return false;
		}
	}
	#nativeReturn(track: Track, element: HTMLAudioElement) {
		const held = this.#continuation;
		this.#continuation = undefined;
		const context = this.#output?.shared?.context;
		if (
			!this.#speakerBlocked() &&
			!this.#held &&
			track.items.current.available?.() !== false &&
			held?.track === track &&
			this.#track === track &&
			this.#live() &&
			!track.stream.signal.aborted &&
			this.#voice?.mutedSession?.() === held.proof &&
			this.#controls.owns(track.key) &&
			session()?.state === "active" &&
			context?.state === "running" &&
			!element.paused &&
			!element.ended &&
			this.#setRate(element, this.#rate)
		) {
			diag("audio.handoff.continued");
			this.#phase(track, "playing");
		} else {
			diag("audio.handoff.rejected");
			element.pause();
		}
	}
	#listen(track: Track, element: HTMLAudioElement, url: MediaInput) {
		const on = (name: string, handler: () => void) => {
			const run = () => {
				if (
					this.#track === track &&
					!track.stream.signal.aborted &&
					(element.srcObject || element.src) === url &&
					this.#live()
				)
					handler();
			};
			const afterNativeEnd = name === "ended" && typeof url !== "string";
			element.addEventListener(name, afterNativeEnd ? () => setTimeout(run, 0) : run, {
				signal: track.stream.signal,
			});
		};
		const progress = () => {
			if (Number.isFinite(element.duration) && element.duration > 0) track.duration = element.duration;
			if (!track.restoring && Number.isFinite(element.currentTime)) track.position = element.currentTime;
			this.#emit();
		};
		on("loadedmetadata", progress);
		on("durationchange", progress);
		let advanced = false;
		let waited = false;
		let loadingWait = false;
		const reset = () => {
			advanced = false;
			waited = false;
			loadingWait = false;
		};
		on("stalled", () => {
			if (this.#pending) diag("audio.start.stalled");
		});
		on("canplay", () => {
			if (this.#pending) diag("audio.start.canplay");
		});
		on("playing", () => {
			if (this.#pending) diag("audio.start.playing");
		});
		on("waiting", () => {
			if (this.#pending && !loadingWait) {
				loadingWait = true;
				diag("audio.start.waiting");
				return;
			}
			if (track.phase !== "playing" || element.seeking || waited) return;
			waited = true;
			diag("audio.clock.waiting");
			this.#sampleClock();
		});
		this.#top?.queue?.addEventListener(
			"clock",
			() => {
				if (
					this.#track === track &&
					this.#live() &&
					track.phase === "playing" &&
					(element.srcObject || element.src) === url &&
					Math.floor(element.currentTime) !== Math.floor(track.position)
				)
					progress();
			},
			{ signal: track.stream.signal },
		);
		on("timeupdate", () => {
			if (
				(!advanced || diagnosticsActive()) &&
				track.phase === "playing" &&
				!element.seeking &&
				element.currentTime > track.position
			) {
				if (advanced) refill("audio.more.progress");
				else {
					advanced = true;
					diag("audio.clock.tick");
				}
			}
			progress();
		});
		on("seeking", () => {
			reset();
			diag("audio.driver.seek");
			progress();
			if (this.#track === track) this.#announce("seeking");
		});
		on("seeked", () => {
			diag("audio.driver.seeked");
			progress();
			if (this.#track === track) this.#announce("seeked");
		});
		on("error", () => {
			if (element.error) this.#fail(track, "media");
		});
		on("pause", () => {
			if (this.#continuation) diag("audio.handoff.paused");
			if (element.paused && !element.ended && (track.phase === "playing" || this.#pending)) this.#pause("paused");
		});
		on("play", () => {
			reset();
			if (!this.#pending && track.phase !== "playing") this.#nativeReturn(track, element);
		});
		on("ended", () => {
			if (!element.ended || track.phase !== "playing") return;
			if (track.items.next) {
				this.#announce("ended");
				if (this.#track !== track || track.phase !== "playing" || this.#move("next")) return;
			}
			this.#phase(track, "ended");
		});
	}
	#move(direction: "next" | "previous") {
		const track = this.#track;
		const current = track?.items[direction];
		if (
			this.#held ||
			!track ||
			!current ||
			track.items.current.available?.() === false ||
			track.stream.signal.aborted
		)
			return false;
		const items =
			direction === "next" ? { current, previous: track.items.current } : { current, next: track.items.current };
		return this.#select(items, 0, track.phase === "playing" || track.phase === "loading", "move");
	}
	prepare(explicitRequest = false) {
		if (!this.#live() || this.#output || this.#lease) return;
		if (explicitRequest ? !visible() || sessionInterrupted() : !activeGesture()) return;
		const element = this.#top?.createAudio();
		if (element) {
			this.#output = { element };
			if (this.#devices?.requiresSpeaker) this.#emit();
		}
	}
	#beginSwitch(from: string, next: Item, output: Output): Switch | undefined {
		const old = this.#track;
		const { element, shared } = output;
		if (
			!old ||
			old.items.current.id !== from ||
			from === next.id ||
			old.native !== !!next.blob ||
			!old.started ||
			old.phase !== "playing" ||
			old.stream.signal.aborted ||
			old.items.current.available?.() === false ||
			!this.#controls.owns(old.key) ||
			this.#pending ||
			!shared ||
			!this.#voice ||
			visible() ||
			element.paused ||
			element.ended ||
			element.error ||
			element.seeking ||
			next.resolve ||
			this.#devices?.restoringOutput
		)
			return;
		const pending = new AbortController();
		diag("audio.request-start");
		const token = shared.requests.requestStart(
			pending.signal,
			false,
			element.ownerDocument.defaultView ?? undefined,
			element,
		);
		if (
			!token ||
			this.#track !== old ||
			old.phase !== "playing" ||
			!this.#controls.owns(old.key) ||
			old.items.current.available?.() === false ||
			next.available?.() === false
		) {
			pending.abort();
			diag("audio.request-start.denied");
			return;
		}
		return { pending, token };
	}
	#select(items: Selection, position: number, play: boolean, intent: "play" | "move" | "request", from?: string) {
		if (
			this.#held ||
			!valid(items.current) ||
			(this.preparedRoute() === "range" && !!items.current.blob) ||
			(this.preparedRoute() === "blob" && items.current.rangeOnly) ||
			items.current.available?.() === false ||
			!this.#top ||
			!Number.isFinite(position) ||
			position < 0
		)
			return false;
		// Silence cannot upgrade a prior native pause into permission for a new selection.
		if (intent === "play" && !visible() && this.#voice?.pausedBeforeBed && this.#voice.background.active)
			return false;
		const first = intent !== "move";
		if (from === undefined) this.prepare(intent === "request" && !this.#track);
		if (!this.#output) return false;
		const shared = this.#output.shared;
		if (play && (interrupted(shared?.context) || (shared && shared.context.state !== "running"))) return false;
		if (first && !visible() && !shared) return false;
		const takeover =
			!!this.#track && (!play || (first && this.#track.phase === "playing")) && this.#controls.owns(this.#track.key);
		const handoff = from === undefined ? undefined : this.#beginSwitch(from, items.current, this.#output);
		if (from !== undefined && !handoff) return false;
		this.#switching = handoff?.pending;
		try {
			this.#stop(items);
		} finally {
			this.#switching = undefined;
		}
		if (handoff?.token.signal.aborted) return false;
		const track: Track = { key: {}, items, stream: new AbortController(), position, duration: 0, phase: "paused" };
		this.#track = track;
		if (play) {
			const accepted = this.#play(track, first, takeover, handoff);
			if (!accepted && handoff) handoff.pending.abort();
			return accepted;
		}
		this.#emit(takeover);
		if (this.#track === track) this.#voice?.idle?.(true);
		return true;
	}
	#action = (
		name: "play" | "pause" | "next" | "previous" | "stop" | "seek" | "forward" | "backward",
		seconds?: number,
	) => {
		const track = this.#track;
		if (name === "stop") {
			if (!track || !this.#live() || !this.#controls.owns(track.key)) return;
			this.#announce("native-stop");
			if (this.#track !== track) return;
		}
		if (name === "play" && this.#speakerBlocked()) return;
		const ctx = this.#output?.shared?.context;
		if (
			!this.#held &&
			track?.items.current.available?.() !== false &&
			name === "play" &&
			track &&
			ctx?.state === "suspended" &&
			!interrupted(ctx) &&
			this.#live() &&
			!track.stream.signal.aborted
		) {
			this.#return = { track, session: session(), mode: session()?.type, timely: liveStart() };
			diag("audio.driver.wait-running");
			return;
		}
		const pos =
			track?.restoring || track?.parked
				? track.position
				: (this.#output?.element.currentTime ?? track?.position ?? 0);
		if (name === "seek" || name === "forward" || name === "backward") {
			const at = name === "seek" ? seconds : pos + (name === "forward" ? 1 : -1) * (seconds ?? 10);
			if (at !== undefined) this.dispatch({ type: "seek", position: at });
		} else this.dispatch({ type: name });
	};
	#switching?: AbortController;
	dispatch(command: DriverCommand): boolean {
		this.#switching?.abort();
		if (!this.#live()) return false;
		if (
			(command.type === "switch" ||
				command.type === "play" ||
				command.type === "next" ||
				command.type === "previous" ||
				command.type === "seek") &&
			this.#speakerBlocked()
		)
			return false;
		if (command.type === "switch" && (this.#continuation || this.#frozen || this.#held)) return false;
		if (command.type === "rate") {
			const { rate } = command;
			if (!supportedRate(rate)) return false;
			const element = this.#output?.element;
			if (element && this.#track && !this.#held && !this.#frozen && !this.#setRate(element, rate)) return false;
			if (this.#rate !== rate) {
				this.#rate = rate;
				this.#emit();
			}
			return true;
		}
		if (this.#frozen && command.type !== "configure" && command.type !== "stop" && command.type !== "pause")
			this.#pause("paused");
		if (this.#held && command.type !== "configure" && command.type !== "pause" && command.type !== "stop")
			return false;
		if (this.#solo && !this.#track && (command.type === "pause" || command.type === "stop"))
			return command.type === "stop";
		if (this.#solo && (command.type !== "configure" || command.shared || !command.idleVoice)) {
			this.#solo.cancel();
			this.#solo = undefined;
		}
		if (this.#held && command.type === "configure") {
			const old = this.#policy;
			if ((old.shared && !command.shared) || (old.ranges && !command.ranges)) this.#release();
			else if (old.lock && !command.lock) {
				this.#policy = { ...old, lock: false };
				this.#pause("paused");
				this.#controls.dispose();
			}
			return false;
		}
		const track = this.#track;
		if (this.#continuation && command.type !== "configure" && command.type !== "queue") this.#pause("paused");
		switch (command.type) {
			case "configure": {
				const old = this.#policy;
				this.#policy = { ...command };
				if (!command.lock) {
					this.#return = undefined;
					if (this.#continuation) this.#pause("paused");
				}
				if (!!command.ranges !== !!old.ranges) {
					this.#release();
				} else if (old.shared && !command.shared && this.#lease) this.#release();
				if (!!command.ranges !== !!old.ranges) this.#top?.queue?.prepareWorker?.(!!command.ranges);
				if (command.quiet !== old.quiet || command.duck !== old.duck) this.#level();
				if (command.lock !== old.lock || command.quiet !== old.quiet || command.duck !== old.duck) this.#emit();
				return true;
			}
			case "queue":
				if (!track || track.items.current.id !== command.selection.current.id) return false;
				track.items = command.selection;
				this.#top?.queue?.select(command.selection);
				return true;
			case "stop":
				if (!track && this.#voice) return true;
				if (this.#lease && !this.#voice) this.#release();
				else this.#stop();

				diag("audio.driver.idle");
				this.#emit();
				if (!this.#track) this.#voice?.idle?.(true);
				return true;
			case "pause":
				return this.#pause("paused");
			case "next":
			case "previous":
				this.#return = undefined;
				return this.#move(command.type);
			case "seek": {
				this.#return = undefined;
				const el = this.#output?.element;
				if (
					!track ||
					!el ||
					track.items.current.available?.() === false ||
					!Number.isFinite(command.position) ||
					track.duration <= 0 ||
					track.stream.signal.aborted
				)
					return false;
				try {
					const at = Math.max(0, Math.min(track.duration, command.position));
					if (track.parked) {
						this.#announce("seeking");
						if (this.#track !== track || !track.parked || track.stream.signal.aborted) return false;
						track.position = at;
						this.#phase(track, "paused");
						if (this.#track === track && track.parked) this.#announce("seeked");
						return true;
					}
					el.currentTime = at;
					if (track.restoring) {
						track.position = at;
						this.#top?.queue?.dispatchEvent(new Event("seek"));
					}
					return true;
				} catch {
					return false;
				}
			}
			case "switch":
				return (
					command.explicitRequest === true &&
					!!command.from &&
					this.#select(command.selection, 0, true, "request", command.from)
				);
			case "play": {
				if (
					command.selection &&
					(!track || track.stream.signal.aborted || command.selection.current.id !== track.items.current.id)
				)
					return this.#select(
						command.selection,
						command.offset ?? 0,
						true,
						command.explicitRequest === true ? "request" : "play",
					);
				if (!track) return false;
				if (!track.parked && track.phase === "ended" && this.#output) this.#output.element.currentTime = 0;
				return this.#play(track, false);
			}
			default:
				return false;
		}
	}
}
function valid(item: Item) {
	return (
		!!item &&
		typeof item.id === "string" &&
		item.id.length > 0 &&
		typeof item.title === "string" &&
		typeof item.mime === "string" &&
		Number.isSafeInteger(item.size) &&
		item.size >= 0 &&
		(item.size !== 0 || typeof item.length === "function" || typeof item.resolve === "function") &&
		typeof item.read === "function"
	);
}
