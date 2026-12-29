import type { OutputLease } from "./contract.web.ts";
import { NativeControls } from "./controls.ts";
import { diag } from "./diagnostics.ts";
import type { Driver, DriverCommand, Item, Selection, Snapshot } from "./driver-contract.ts";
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
const visible = () => document.visibilityState === "visible";
const interrupted = (ctx?: AudioContext) => sessionInterrupted() || String(ctx?.state) === "interrupted";
const activeGesture = () => visible() && navigator.userActivation?.isActive !== false;

export function createDriver(signal: AbortSignal, current: () => boolean, frame = NativeFrame.create()) {
	const player = new Transport(signal, current, frame);
	const client: Driver = Object.assign(player.events, {
		signal,
		snapshot: () => player.snapshot(),
		dispatch: (command: DriverCommand) => player.dispatch(command),
	});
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
	#bond?: AbortController;
	constructor(signal: AbortSignal, current: () => boolean, frame?: NativeFrame) {
		this.#frame = frame;
		this.#live = () => !signal.aborted && !!frame && !frame.signal.aborted && current();
		const close = () => {
			this.#release();
			frame?.dispose();
		};
		signal.addEventListener("abort", close, { once: true });
		frame?.signal.addEventListener("abort", () => this.#release(), { once: true, signal });
		window.addEventListener("pagehide", close, { signal, once: true });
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
			prepared: this.#ready && this.#live() && !!this.#output && (!context || context.state === "running"),
		});
	}
	#emit() {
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
			);
		} else this.#controls.dispose();
		this.events.dispatchEvent(new CustomEvent("change", { detail: s }));
	}
	#phase(track: Track, phase: Track["phase"], reason?: string) {
		if (track !== this.#track) return;
		if (phase !== track.phase) diag(`audio.driver.${phase}`);
		track.phase = phase;
		track.reason = reason;
		this.#emit();
	}
	#cancel() {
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
		this.#bond?.abort();
		this.#bond = undefined;
		diag("audio.revoke");
		this.#emit();
	}
	#level() {
		const shared = this.#output?.shared;
		if (!shared) return;
		const lower = this.#policy.duck && this.#policy.quiet;
		shared.gain.gain.setTargetAtTime(lower ? 0.2 : 1, shared.context.currentTime, lower ? 0.012 : 0.085);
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
				this.#output = { element, shared: { context, gain, requests, primerPaused } };
				this.#level();
				diag("audio.bind-native");
				this.#emit();
			} catch {
				diag("audio.native-denied.graph");
				cancel();
			}
		};
		const primer = new PreparedAudio(element, bind);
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
			if (!this.#output) bind();
			else this.#emit();
		};
		document.addEventListener(
			"visibilitychange",
			() => {
				diag(visible() ? "audio.hide.return" : "audio.hide");
				if (!this.#output && !visible()) cancel();
			},
			{ signal },
		);
		return {
			cancel,
			attached: () => (this.#bond === lease && !signal.aborted ? signal : undefined),
			beforeResume: (explicit) =>
				!context ||
				signal.aborted ||
				(!interrupted(context) && (explicit ? visible() : context.state === "running")),
			attach: (ctx, proof) => {
				if (signal.aborted || context) return;
				if (!visible() || !this.#live()) return cancel();
				context = ctx;
				muted = proof;
				this.#bond = lease;
				context.addEventListener("statechange", state, { signal });
				session()?.addEventListener?.("statechange", state, { signal });
				diag("audio.attach");
				state();
			},
		};
	}
	#pause(phase: "paused" | "suspended") {
		const track = this.#track;
		if (!track || track.stream.signal.aborted) return false;
		this.#cancel();
		this.#output?.element.pause();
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
			const token =
				guard && shared
					? shared.requests.requestStart(
							signal,
							shared.primerPaused,
							element.ownerDocument.defaultView ?? undefined,
						)
					: undefined;
			if (guard && (!token || !shared?.requests.prepared(signal, token))) {
				this.#fail(track, "hidden-denied");
				return false;
			}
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
		});
		on("seeked", () => {
			diag("audio.driver.seeked");
			progress();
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
			if (!this.#move("next")) this.#phase(track, "ended");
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
	#select(items: Selection, position: number, play: boolean, first: boolean) {
		if (!this.#ready || !this.#frame || !Number.isFinite(position) || position < 0 || !valid(items.current))
			return false;
		if (!this.#output) {
			if (!activeGesture() || this.#lease) return false;
			const element = this.#frame.createAudio();
			if (!element) return false;
			this.#output = { element };
		}
		const shared = this.#output.shared;
		if (play && (interrupted(shared?.context) || (shared && shared.context.state !== "running"))) return false;
		if (first && !visible() && !shared) return false;
		this.#stop();
		const track: Track = { key: {}, items, stream: new AbortController(), position, duration: 0, phase: "paused" };
		this.#track = track;
		if (play) return this.#play(track, first);
		this.#emit();
		return true;
	}
	#action = (
		name: "play" | "pause" | "next" | "previous" | "stop" | "seek" | "forward" | "backward",
		seconds?: number,
	) => {
		const pos = this.#track?.position ?? 0;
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
				if (old.shared && !command.shared && this.#lease) this.#release();
				if (command.quiet !== old.quiet || command.duck !== old.duck) this.#level();
				if (command.lock !== old.lock) this.#emit();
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
