import type { OutputLease } from "./contract.web.ts";
import { NativeControls } from "./controls.ts";
import type { DeviceHub } from "./devices.ts";
import { diag } from "./diagnostics.ts";
import type { Driver, DriverCommand, DriverEventName, Item, Selection, Snapshot } from "./driver-contract.ts";
import { sessionInterrupted } from "./hold.ts";
import { NativeFrame } from "./native-frame.ts";
import { PreparedAudio } from "./prime.ts";
import { session, startRequests } from "./request.ts";

type Policy = Extract<DriverCommand, { type: "configure" }>;
type Output = {
	element: HTMLAudioElement;
	shared?: {
		context: AudioContext;
		gain: GainNode;
		target: number;
		requests: ReturnType<typeof startRequests>;
		primerPaused: boolean;
	};
};
type Track = {
	key: object;
	items: Selection;
	stream: AbortController;
	phase: Exclude<Snapshot["phase"], "idle">;
	reason?: string;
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

export function createDriver(
	signal: AbortSignal,
	current: () => boolean,
	frame = NativeFrame.create(),
	devices?: DeviceHub,
) {
	const player = new Transport(signal, current, frame, devices);
	const client = Object.assign(player.events, {
		...(devices ? { devices: devices.client(signal, current, () => player.prepare()) } : {}),
		signal,
		snapshot: () => player.snapshot(),
		dispatch: (command: DriverCommand) => player.dispatch(command),
	}) as Driver;
	return { client, begin: () => player.begin() };
}

class Transport {
	readonly events = new EventTarget();
	#live: () => boolean;
	#frame?: NativeFrame;
	#ready = false;
	#controls = new NativeControls();
	#policy: Policy = { type: "configure", shared: false, lock: false, quiet: false, duck: false };
	#output?: Output;
	#track?: Track;
	#pending?: AbortController;
	#lease?: AbortController;
	#return?: { track: Track; session: ReturnType<typeof session>; mode?: string };
	readonly #devices?: DeviceHub;
	constructor(signal: AbortSignal, current: () => boolean, frame?: NativeFrame, devices?: DeviceHub) {
		this.#devices = devices;
		this.#frame = frame;
		this.#live = () => !signal.aborted && !!frame && !frame.signal.aborted && current();
		signal.addEventListener(
			"abort",
			() => {
				this.#release();
				frame?.dispose();
			},
			{ once: true },
		);
		frame?.signal.addEventListener("abort", () => this.#release(), { once: true, signal });
		window.addEventListener("pagehide", () => frame?.dispose(), { signal, once: true });
		void frame?.ready.then((ok) => {
			if (ok && this.#live()) {
				this.#ready = true;
				this.#emit();
			}
		});
	}
	snapshot(): Snapshot {
		const item = this.#track;
		const context = this.#output?.shared?.context;
		return Object.freeze({
			id: item?.items.current.id,
			phase: item?.phase ?? "idle",
			reason: item?.reason,
			position: item?.position ?? 0,
			duration: item?.duration ?? 0,
			seekable: !!item && item.duration > 0 && !item.stream.signal.aborted,
			prepared: this.#ready && this.#live() && context?.state === "running",
			gain: context?.state === "running" ? this.#output?.shared?.target : undefined,
		});
	}
	#announce(type: DriverEventName, detail = this.snapshot()) {
		this.events.dispatchEvent(new CustomEvent(type, { detail }));
	}
	#last: Snapshot = { phase: "idle", prepared: false, position: 0, duration: 0, seekable: false };
	#emit(transfer = false) {
		const s = this.snapshot();
		const track = this.#track;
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
					playing: s.phase === "playing",
					seekable: s.seekable,
				},
				this.#action,
				view,
				transfer,
			);
		} else this.#controls.dispose();
		const output = this.#output;
		this.#devices?.renderer(
			output && track && s.phase === "playing"
				? {
						key: track.key,
						element: output.element,
						shared: !!output.shared,
						current: () =>
							this.#live() && this.#track === track && !track.stream.signal.aborted && track.phase === "playing",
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
		if (event && s.phase !== previous.phase) announce(event);
	}
	#phase(track: Track, phase: Track["phase"], reason?: string) {
		if (track !== this.#track) return;
		if (phase !== track.phase) diag(`audio.driver.${phase}`);
		track.phase = phase;
		track.reason = reason;
		this.#emit();
	}
	#cancel() {
		this.#return = undefined;
		const pending = this.#pending;
		this.#pending = undefined;
		pending?.abort();
	}
	#stop() {
		const track = this.#track;
		this.#track = undefined;
		this.#cancel();
		this.#controls.dispose();
		track?.stream.abort();
		const element = this.#output?.element;
		if (element) {
			element.pause();
			element.removeAttribute("src");
			element.load();
		}
	}
	#release() {
		this.#stop();
		this.#output = undefined;
		const lease = this.#lease;
		this.#lease = undefined;
		lease?.abort();

		diag("audio.revoke");
		this.#emit();
	}
	#level() {
		const shared = this.#output?.shared;
		if (!shared) return;
		const lower = this.#policy.duck && this.#policy.quiet;
		shared.gain.gain.setTargetAtTime(lower ? 0.2 : 1, shared.context.currentTime, lower ? 0.012 : 0.085);
		shared.target = lower ? 0.2 : 1;
		diag(lower ? "audio.duck" : "audio.rise");
	}
	begin(): OutputLease | undefined {
		if (
			!this.#live() ||
			!activeGesture() ||
			!this.#policy.shared ||
			this.#lease ||
			this.#track ||
			sessionInterrupted()
		)
			return;
		this.#output = undefined;
		const element = this.#frame?.createAudio();
		if (!element) {
			diag("audio.prepare.frame-miss");
			return;
		}
		const lease = new AbortController();
		this.#lease = lease;
		const { signal } = lease;
		let context: AudioContext | undefined;
		let muted: (() => AbortSignal | undefined) | undefined;
		let firstRunning = false;
		const cancel = () => {
			if (this.#lease === lease) this.#release();
		};
		const bind = () => {
			if (signal.aborted || this.#output || !context || !primer.primed || !firstRunning) return;
			if (!visible() || interrupted(context) || context.state !== "running" || !this.#live()) return cancel();
			const primerPaused = primer.claimPause();
			if (!primer.take()) return cancel();
			try {
				element.removeAttribute("src");
				element.load();
				const gain = context.createGain();
				const source = context.createMediaElementSource(element);
				signal.addEventListener(
					"abort",
					() => {
						source.disconnect();
						gain.disconnect();
						diag("audio.native-cut");
					},
					{ once: true },
				);
				source.connect(gain);
				gain.connect(context.destination);
				const requests = startRequests(context, () => !signal.aborted && this.#live(), muted);
				this.#output = { element, shared: { context, gain, target: 1, requests, primerPaused } };
				this.#level();
				diag("audio.bind-native");
				this.#emit();
			} catch {
				diag("audio.native-denied.graph");
				cancel();
			}
		};
		const primer = new PreparedAudio(element, bind, cancel);
		signal.addEventListener("abort", () => primer.dispose(), { once: true });
		const state = () => {
			if (!context || signal.aborted) return;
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
			if (!this.#live() || hard || context.state === "closed") return cancel();
			if (!running) {
				if (!this.#output) {
					if (firstRunning) cancel();
					return;
				}
				if (this.#track) this.#pause("suspended");
				else cancel();
				return;
			}
			if (!firstRunning) {
				firstRunning = true;
				diag("audio.first-running");
			}
			if (!this.#output) return bind();
			const intent = this.#return;
			this.#return = undefined;
			if (
				intent &&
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
				if (!this.#output && !visible()) cancel();
			},
			{ signal },
		);
		return {
			cancel,
			attached: () => (context && this.#lease === lease && !signal.aborted ? signal : undefined),
			beforeResume: (explicit) =>
				!context ||
				signal.aborted ||
				(!interrupted(context) && (explicit ? visible() : context.state === "running")),
			attach: (ctx, proof) => {
				if (signal.aborted || context) return;
				if (!visible() || !this.#live()) return cancel();
				context = ctx;
				muted = proof;

				context.addEventListener("statechange", state, { signal });
				session()?.addEventListener?.(
					"statechange",
					() => {
						this.#return = undefined;
						state();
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
		this.#cancel();
		const audio = this.#output?.element;
		audio?.pause();
		if (audio && audio.readyState > 0 && Number.isFinite(audio.currentTime)) track.position = audio.currentTime;
		this.#phase(track, phase);
		return true;
	}
	#fail(track: Track, reason: string) {
		if (this.#track !== track) return;
		this.#cancel();
		track.stream.abort();
		this.#output?.element.pause();
		this.#phase(track, "error", reason);
	}
	#play(track: Track, first: boolean) {
		const output = this.#output;
		if (!output || track.stream.signal.aborted || !this.#live() || interrupted(output.shared?.context)) return false;
		const { element, shared } = output;
		if (shared && shared.context.state !== "running") return false;
		if (this.#pending || track.phase === "playing") return true;
		const pending = new AbortController();
		this.#pending = pending;
		const signal = pending.signal;
		try {
			const guard = first && !visible();
			if (guard) diag("audio.request-start");
			const token =
				guard && shared
					? shared.requests.requestStart(
							signal,
							shared.primerPaused,
							element.ownerDocument.defaultView ?? undefined,
						)
					: undefined;
			if (guard && (!token || !shared?.requests.prepared(signal, token))) {
				diag("audio.request-start.denied");
				this.#fail(track, "hidden-denied");
				return false;
			}
			if (token) diag("audio.use-prepared");
			if (shared) shared.primerPaused = false;
			token?.signal.addEventListener(
				"abort",
				() => {
					if (this.#pending === pending) this.#pause("paused");
				},
				{ once: true, signal },
			);
			if (!element.src) {
				const url = this.#frame?.open(track.items.current, track.stream.signal, element, () =>
					this.#fail(track, "stream"),
				);
				if (!url) throw Error();
				this.#listen(track, element, url);
				element.src = url;
				if (track.position > 0) element.currentTime = track.position;
			}
			const promise = element.play();
			this.#phase(track, "loading");
			void promise.then(
				() => {
					if (this.#pending !== pending) return;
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
					this.#phase(track, "playing");
				},
				() => {
					if (this.#pending === pending) this.#fail(track, "denied");
				},
			);
			return true;
		} catch {
			this.#fail(track, "unavailable");
			return false;
		}
	}
	#listen(track: Track, element: HTMLAudioElement, url: string) {
		const on = (name: string, handler: () => void) =>
			element.addEventListener(
				name,
				() => {
					if (this.#track === track && !track.stream.signal.aborted && element.src === url && this.#live())
						handler();
				},
				{ signal: track.stream.signal },
			);
		const progress = () => {
			if (Number.isFinite(element.duration) && element.duration > 0) track.duration = element.duration;
			if (Number.isFinite(element.currentTime)) track.position = element.currentTime;
			this.#emit();
		};
		on("loadedmetadata", progress);
		on("durationchange", progress);
		on("timeupdate", progress);
		on("seeking", () => {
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
			if (element.paused && !element.ended && (track.phase === "playing" || this.#pending)) this.#pause("paused");
		});
		on("play", () => {
			if (!this.#pending && track.phase !== "playing") element.pause();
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
		if (!track || !current || track.stream.signal.aborted) return false;
		const items =
			direction === "next" ? { current, previous: track.items.current } : { current, next: track.items.current };
		return this.#select(items, 0, track.phase === "playing" || track.phase === "loading", false);
	}
	prepare() {
		if (!this.#live() || !this.#ready || this.#output || this.#lease || !activeGesture()) return;
		const element = this.#frame?.createAudio();
		if (element) this.#output = { element };
	}
	#select(items: Selection, position: number, play: boolean, first: boolean) {
		if (!this.#ready || !this.#frame || !Number.isFinite(position) || position < 0 || !valid(items.current))
			return false;
		this.prepare();
		if (!this.#output) return false;
		const shared = this.#output.shared;
		if (play && (interrupted(shared?.context) || (shared && shared.context.state !== "running"))) return false;
		if (first && !visible() && !shared) return false;
		const takeover = !play && !!this.#track && this.#controls.owns(this.#track.key);
		this.#stop();
		const track: Track = { key: {}, items, stream: new AbortController(), position, duration: 0, phase: "paused" };
		this.#track = track;
		if (play) return this.#play(track, first);
		this.#emit(takeover);
		return true;
	}
	#action = (
		name: "play" | "pause" | "next" | "previous" | "stop" | "seek" | "forward" | "backward",
		seconds?: number,
	) => {
		const track = this.#track;
		const ctx = this.#output?.shared?.context;
		if (
			name === "play" &&
			track &&
			ctx?.state === "suspended" &&
			!interrupted(ctx) &&
			this.#live() &&
			!track.stream.signal.aborted
		) {
			this.#return = { track, session: session(), mode: session()?.type };
			diag("audio.driver.wait-running");
			return;
		}
		const pos = this.#output?.element.currentTime ?? track?.position ?? 0;
		if (name === "seek" || name === "forward" || name === "backward") {
			const at = name === "seek" ? seconds : pos + (name === "forward" ? 1 : -1) * (seconds ?? 10);
			if (at !== undefined) this.dispatch({ type: "seek", position: at });
		} else this.dispatch({ type: name });
	};
	dispatch(command: DriverCommand): boolean {
		if (!this.#live()) return false;
		const track = this.#track;
		switch (command.type) {
			case "configure": {
				const old = this.#policy;
				this.#policy = { ...command };
				if (!command.lock) this.#return = undefined;
				if (old.shared && !command.shared && this.#lease) this.#release();
				if (command.quiet !== old.quiet || command.duck !== old.duck) this.#level();
				if (command.lock !== old.lock || command.quiet !== old.quiet || command.duck !== old.duck) this.#emit();
				return true;
			}
			case "queue":
				if (!track || track.items.current.id !== command.selection.current.id) return false;
				track.items = command.selection;
				return true;
			case "stop":
				this.#stop();
				diag("audio.driver.idle");
				this.#emit();
				return true;
			case "pause":
				return this.#pause("paused");
			case "next":
			case "previous":
				return this.#move(command.type);
			case "seek": {
				const el = this.#output?.element;
				if (
					!track ||
					!el ||
					!Number.isFinite(command.position) ||
					track.duration <= 0 ||
					track.stream.signal.aborted
				)
					return false;
				try {
					el.currentTime = Math.max(0, Math.min(track.duration, command.position));
					return true;
				} catch {
					return false;
				}
			}
			case "play": {
				if (
					command.selection &&
					(!track || track.stream.signal.aborted || command.selection.current.id !== track.items.current.id)
				)
					return this.#select(command.selection, command.offset ?? 0, true, true);
				if (!track) return false;
				if (track.phase === "ended" && this.#output) this.#output.element.currentTime = 0;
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
		(item.size !== 0 || typeof item.length === "function") &&
		typeof item.read === "function"
	);
}
