import type {
	ClientDevices,
	DeviceAction,
	DeviceKind,
	DevicePort,
	DeviceRow,
	DeviceScope,
	DeviceSnapshot,
	DeviceStatus,
	ProviderDevices,
	QueueResume,
	VoiceDevices,
} from "./device-contract.ts";
import type { Bookmark } from "./restore.ts";

type Renderer = AudioContext | HTMLAudioElement;
type RestoreOutput = (renderer: Renderer, signal: AbortSignal) => Promise<() => void>;
type Target = {
	recovery?: boolean;
	element?: HTMLAudioElement & { webkitShowPlaybackTargetPicker?(): void };
	shared: boolean;
	context?: AudioContext;
	key: object;
	current: () => boolean;
};
type Entry = { id: string; kind: DeviceKind; handle: string; label: string; named?: boolean };
type Offer = Parameters<ClientDevices["attachPlayer"]>[0];
type Voice = { adapter: VoiceDevices; selected?: string; reset?: Entry; captured?: string; version: number };
const remoteDisabled = (element: HTMLAudioElement) =>
	element.disableRemotePlayback || element.hasAttribute?.("disableremoteplayback");
const visible = () => document.visibilityState === "visible";
const same = (a: DeviceScope, b: DeviceScope) => a.session === b.session && a.conversation === b.conversation;
function errorStatus(error: unknown): DeviceStatus {
	switch ((error as { name?: string } | null)?.name) {
		case "SecurityError":
		case "NotAllowedError":
			return "denied";
		case "NotFoundError":
		case "InvalidStateError":
			return "unavailable";
		case "NotSupportedError":
			return "unsupported";
		default:
			return "failed";
	}
}
function view(target?: Target) {
	if (!target || !target.current() || (target.shared && target.context?.state !== "running")) return;
	const element = target.element;
	if (!element) return target.context ? window : undefined;
	try {
		const owner = element.ownerDocument,
			win = owner.defaultView;
		if (
			win &&
			win.document === owner &&
			win.origin === window.origin &&
			win.isSecureContext &&
			(target.recovery || (!element.paused && !element.ended))
		)
			return win;
	} catch {
		return;
	}
}
function sessionRoute(target: Target) {
	if (!target.shared) return true;
	if (target.element?.ownerDocument !== document) return false;
	return (
		/iPhone|iPad|iPod/.test(navigator.userAgent) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
	);
}
function sink(target: Target) {
	const context = target.context as (AudioContext & { setSinkId?(id: string): Promise<void> }) | undefined;
	if (target.shared && context && typeof context.setSinkId === "function") return context;
	if (sessionRoute(target) && typeof target.element?.setSinkId === "function") return target.element;
}
function trusted(event: Event) {
	return (
		event instanceof Event &&
		event.isTrusted &&
		event.type === "click" &&
		!!event.currentTarget &&
		visible() &&
		navigator.userActivation?.isActive !== false
	);
}
function labelOf(row: MediaDeviceInfo) {
	const name = row.label.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
	if (!name || name.includes(row.deviceId) || (row.groupId && name.includes(row.groupId))) return "";
	return Array.from(name).slice(0, 100).join("");
}

export class DeviceHub extends EventTarget implements DevicePort {
	#entries: Entry[] = [];
	#status: DeviceSnapshot["status"] = "idle";
	#generation = 0;
	#voices = new Set<Voice>();
	#offer?: Offer;
	#playerScope?: DeviceScope;
	#queue?: QueueResume;
	get queue() {
		return this.#queue;
	}
	activeVoice() {
		if (!this.#enabled) return;
		const active = [...this.#voices].filter((v) => v.adapter.phase() === "active");
		if (active.length === 1) return active[0].adapter.scope;
	}
	checkpoint(scope: DeviceScope) {
		if (!this.#enabled) return;
		const record = this.#voice(scope);
		const adapter = record?.adapter;
		const muted = adapter?.phase() === "active" ? adapter.muted?.() : undefined;
		const voice: Bookmark["voice"] = typeof muted === "boolean" ? (muted ? "muted" : "open") : muted;
		const current = this.#queue?.playing();
		const music = current?.agent && (!this.#playerScope || !same(scope, this.#playerScope)) ? undefined : current;
		if (!voice && !music) return;
		const input = voice && record?.selected ? record.selected : undefined;
		const renderer = this.#target && sink(this.#target);
		const output = renderer && this.#requested.get(renderer);
		return {
			voice,
			music,
			input: input === "default" ? undefined : input,
			output: output === "default" ? undefined : output,
		};
	}
	resume(
		scope: DeviceScope,
		voice?: Bookmark["voice"],
		music?: Bookmark["music"],
		devices?: Pick<Bookmark, "input" | "output">,
	) {
		if (!this.#enabled) return {};
		const record = this.#voice(scope);
		const queue = this.#queue;
		const life = this.#watch;
		if (!life) return {};
		const output = devices?.output ? this.#restoreSink(devices.output, life.signal) : undefined;
		const restore = (run: (e: Event) => boolean) => (e: Event) => {
			if (life.signal.aborted || !trusted(e)) return false;
			this.#restoringOutput = output;
			try {
				return run(e);
			} finally {
				this.#restoringOutput = undefined;
			}
		};
		const start =
			voice && record?.adapter.muted && record.adapter.canStart()
				? restore((e) => {
						if (this.#voice(scope) !== record || !record.adapter.canStart()) return false;
						if (devices?.input && record.selected === undefined && !this.#selectInput(record, devices.input, e))
							return false;
						return (
							!life.signal.aborted &&
							this.#voice(scope) === record &&
							record.adapter.start(e, voice === "headset" ? voice : voice === "muted")
						);
					})
				: undefined;
		const play =
			music && queue?.ready(music.id)
				? music.agent
					? this.#offer?.({ session: scope.session, conversation: scope.conversation })
					: () => this.#queue === queue && queue.play(music.id)
				: undefined;
		return { start, play: play && restore(play) };
	}
	#selectInput(voice: Voice, id: string, event: Event) {
		if (!voice.adapter.canSelect() || !voice.adapter.select(id, event)) return false;
		voice.selected = id;
		voice.reset = id
			? { kind: "input", id: "", label: "Use system default microphone", handle: crypto.randomUUID() }
			: undefined;
		voice.version++;
		this.#emit();
		return true;
	}
	#restoringOutput?: RestoreOutput;
	get restoringOutput() {
		return this.#restoringOutput;
	}
	#requireSpeaker = false;
	#binding = new WeakSet<Renderer>();
	#confirming = false;
	get requiresSpeaker() {
		return this.#requireSpeaker;
	}
	outputBlocked(renderer?: Renderer) {
		if (!this.#requireSpeaker) return false;
		const id = renderer && this.#requested.get(renderer);
		return !id || !renderer || this.#confirming || this.#busy || (renderer as { sinkId?: unknown }).sinkId !== id;
	}
	#restoreSink(id: string, life: AbortSignal): RestoreOutput {
		const bindings: Promise<void>[] = [];
		const signals = [life];
		const renderers = new Set<Renderer>();
		const unavailable = new Error("Previous speaker unavailable. Check system output and restart.");
		const check = () => {
			if (signals.some((signal) => signal.aborted) || !visible()) throw unavailable;
			for (const renderer of renderers) if ((renderer as { sinkId?: unknown }).sinkId !== id) throw unavailable;
		};
		const bind = async (renderer: Renderer) => {
			const target = renderer as { setSinkId?(id: string): Promise<void> };
			if (!target.setSinkId || this.#binding.has(renderer)) throw unavailable;
			this.#binding.add(renderer);
			try {
				await target.setSinkId(id);
			} finally {
				this.#binding.delete(renderer);
				if (!this.#confirming) this.#emit();
			}
		};
		const awaitRestoreBindings = async () => {
			this.#confirming = true;
			await Promise.resolve();
			const cancel = AbortSignal.any([...signals, AbortSignal.timeout(10000)]);
			const stopped = Promise.withResolvers<void>();
			const abort = () => stopped.reject(unavailable);
			if (cancel.aborted) abort();
			else cancel.addEventListener("abort", abort, { once: true });
			try {
				await Promise.race([Promise.all(bindings), stopped.promise]);
				check();
				for (const renderer of renderers) this.#requested.set(renderer, id);
				return check;
			} catch {
				throw unavailable;
			} finally {
				cancel.removeEventListener("abort", abort);
				this.#confirming = false;
				this.#emit();
			}
		};
		let ready: Promise<() => void> | undefined;
		return (renderer, signal) => {
			this.#requireSpeaker = true;
			signals.push(signal);
			if (!renderers.has(renderer)) {
				renderers.add(renderer);
				this.#requested.delete(renderer);
				bindings.push(bind(renderer));
			}
			ready ??= awaitRestoreBindings();
			return ready;
		};
	}
	#target?: Target;
	#duplex?: Target;
	#player?: Target;
	#requested = new WeakMap<object, string>();
	#destinationIds = new Set<string>();
	#watch?: AbortController;
	#enabled = false;
	#busy = false;
	#emit() {
		this.dispatchEvent(new Event("change"));
	}
	enable() {
		if (this.#enabled) return;
		this.#enabled = true;
		const watch = new AbortController();
		this.#watch = watch;
		const options = { signal: watch.signal };
		const update = () => {
			if (this.#status !== "idle" && visible()) void this.refresh();
		};
		const invalidate = () => {
			this.#entries = [];
			this.#status = this.#status === "idle" ? "idle" : "stale";
			this.#destinationIds.clear();
			this.#generation++;
			update();
			this.#emit();
		};
		navigator.mediaDevices?.addEventListener?.("devicechange", invalidate, options);
		document.addEventListener("visibilitychange", update, options);
		document.addEventListener("resume", update, options);
		window.addEventListener("pageshow", update, options);
		window.addEventListener("pagehide", () => this.reset(), options);
		this.#emit();
	}
	suspend() {
		this.#enabled = false;
		this.#watch?.abort();
		this.#watch = undefined;
		this.#generation++;
		this.#requested = new WeakMap();
		this.#entries = [];
		this.#destinationIds.clear();
		this.#status = "idle";
		this.#emit();
	}
	reset() {
		this.dispatchEvent(new Event("reset"));
		this.#voices.clear();
		this.#requireSpeaker = false;
		this.#target = this.#duplex = this.#player = undefined;
		this.#queue = undefined;
		this.#offer = undefined;
		this.#playerScope = undefined;
		this.suspend();
	}
	#voice(scope?: DeviceScope) {
		if (!scope) return;
		const matches = [...this.#voices].filter((item) => same(item.adapter.scope, scope));
		return matches.length === 1 ? matches[0] : undefined;
	}
	snapshot(scope?: DeviceScope): DeviceSnapshot {
		const record = this.#voice(scope),
			adapter = record?.adapter;
		const target = this.#target;
		const active = !!view(target);
		const renderer = target && sink(target);
		const canSelectOutput = !!(
			active &&
			renderer &&
			!this.#confirming &&
			!this.#binding.has(renderer) &&
			this.#entries.some((item) => item.kind === "output" && this.#destinationIds.has(item.id))
		);
		const voice = adapter?.phase() ?? "unavailable";
		const canSelectInput = voice === "stopped" && !!adapter?.canSelect();
		const entries = record?.reset ? [record.reset, ...this.#entries] : this.#entries;
		const devices = entries.map(
			({ kind, id, label, handle }): DeviceRow => ({
				kind,
				label,
				handle,
				...(kind === "output" && id === "default" ? { systemDefault: true } : {}),
				selectable: kind === "input" ? canSelectInput : canSelectOutput && this.#destinationIds.has(id),
				active: kind === "input" && record?.captured === id,
				requested: kind === "input" ? record?.selected === id : !!renderer && this.#requested.get(renderer) === id,
			}),
		);
		return {
			status: this.#status,
			devices,
			voice,
			route: target ? (target.shared ? "shared" : "direct") : "none",
			outputBlocked: this.outputBlocked(renderer),
			canPick: !!(
				active &&
				!target?.recovery &&
				target &&
				sessionRoute(target) &&
				target.element &&
				!remoteDisabled(target.element) &&
				typeof target.element.webkitShowPlaybackTargetPicker === "function"
			),
			canSelectOutput,
			canSelectInput,
			canStartVoice: voice === "stopped" && !!adapter?.canStart(),
			canPlay: !!(scope && this.#offer?.(scope)),
		};
	}
	async refresh(): Promise<DeviceStatus> {
		if (!this.#enabled) return "unavailable";
		if (!visible()) return "unavailable";
		const generation = ++this.#generation;
		const previous = this.#entries;
		this.#status = "loading";
		this.#entries = [];
		this.#destinationIds.clear();
		this.#emit();
		const target = this.#target;
		const win = target?.shared ? window : view(target);
		try {
			if (!navigator.mediaDevices?.enumerateDevices) {
				this.#entries = [];
				this.#status = "unsupported";
				return this.#status;
			}
			const [rows, child] = await Promise.all([
				navigator.mediaDevices.enumerateDevices(),
				win && win !== window ? win.navigator.mediaDevices?.enumerateDevices?.().catch(() => []) : undefined,
			]);
			const outputs = child ?? (win === window ? rows : []);
			if (generation !== this.#generation) return "stale";
			if (!visible()) {
				this.#status = "unavailable";
				this.#entries = [];
				return this.#status;
			}
			if (target === this.#target && view(target))
				for (const row of outputs)
					if (row.kind === "audiooutput" && row.deviceId) this.#destinationIds.add(row.deviceId);
			const entries: Entry[] = [];
			let hidden = false;
			for (const row of rows) {
				if (row.kind !== "audioinput" && row.kind !== "audiooutput") continue;
				const id = row.deviceId;
				if (!id) {
					hidden = true;
					continue;
				}
				const kind = row.kind === "audioinput" ? "input" : "output";
				if (entries.some((item) => item.kind === kind && item.id === id)) continue;
				const label = labelOf(row);
				if (!label) hidden = true;
				const display =
					label ||
					`${kind === "input" ? "Microphone" : "Speaker"} ${entries.filter((item) => item.kind === kind).length + 1}`;
				const prior = previous.find((item) => item.kind === kind && item.id === id && item.label === display);
				entries.push({
					kind,
					id,
					handle: prior?.handle ?? crypto.randomUUID(),
					label: display,
					named: !!label,
				});
			}
			this.#entries = entries;
			this.#status = hidden ? "hidden" : entries.length ? "ok" : "unavailable";
		} catch (error) {
			if (generation !== this.#generation) return "stale";
			this.#entries = [];
			this.#status = errorStatus(error);
		} finally {
			if (generation === this.#generation) this.#emit();
		}
		return this.#status;
	}
	#action(action: DeviceAction, scope?: DeviceScope, handle?: string) {
		if (!this.#enabled) return;
		const state = this.snapshot(scope);

		const voice = this.#voice(scope),
			version = voice?.version;
		const row =
			action === "input" && voice?.reset?.handle === handle
				? voice?.reset
				: this.#entries.find((item) => item.handle === handle && item.kind === action);
		const target = this.#target;
		const offer = this.#offer;
		const play = action === "play" && scope ? offer?.(scope) : undefined;
		if (
			(action === "input" && (!voice || !state.canSelectInput || !row)) ||
			(action === "start-voice" && (!voice || !state.canStartVoice)) ||
			(action === "play" && !play) ||
			(action === "picker" && !state.canPick) ||
			(action === "output" && (!row || !state.canSelectOutput || !this.#destinationIds.has(row.id)))
		)
			return;
		const life = this.#watch;
		return async (event: Event): Promise<DeviceStatus> => {
			if (!life || life.signal.aborted) return "stale";
			if (!trusted(event)) return "gesture";
			if (row && row !== voice?.reset && !this.#entries.some((item) => item.handle === row.handle)) return "stale";
			try {
				if (action === "play" && play) return offer === this.#offer && play(event) ? "requested" : "stale";
				if ((action === "input" || action === "start-voice") && voice) {
					if (this.#voice(scope) !== voice || voice.version !== version || voice.adapter.phase() !== "stopped")
						return "stale";
					if (action === "input" && row)
						return this.#selectInput(voice, row.id, event) ? "requested" : "unavailable";
					return voice.adapter.canStart() && voice.adapter.start(event) ? "requested" : "unavailable";
				}
				if (!target || target !== this.#target || !view(target)) return "stale";
				const { element } = target;
				if (action === "picker" && element?.webkitShowPlaybackTargetPicker && !remoteDisabled(element)) {
					element.webkitShowPlaybackTargetPicker();
					return "requested";
				}
				if (action === "output" && row && this.#destinationIds.has(row.id)) {
					if (this.#busy) return "busy";
					this.#busy = true;
					try {
						const renderer = sink(target);
						if (!renderer?.setSinkId) return "unsupported";
						if (this.#confirming || this.#binding.has(renderer)) return "busy";
						await renderer.setSinkId(row.id);
						if (
							life.signal.aborted ||
							this.#target !== target ||
							!view(target) ||
							!this.#entries.some((item) => item.handle === row.handle)
						)
							return "stale";
						if (this.#requireSpeaker && (renderer as { sinkId?: unknown }).sinkId !== row.id) return "failed";
						this.#requested.set(renderer, row.id);
						return "requested";
					} finally {
						this.#busy = false;
						this.#emit();
					}
				}
				return "unavailable";
			} catch (error) {
				return errorStatus(error);
			}
		};
	}
	offer(action: DeviceAction, scope: DeviceScope, handle?: string) {
		return this.#action(action, scope, handle);
	}
	activate(action: DeviceAction, event: Event, handle?: string, scope?: DeviceScope) {
		return this.#action(action, scope, handle)?.(event) ?? Promise.resolve<DeviceStatus>("unavailable");
	}
	duplex(context: AudioContext, signal: AbortSignal, current: () => boolean) {
		if (signal.aborted || !current()) return;
		const target = { key: signal, shared: true, context, current: () => !signal.aborted && current() };
		const update = () => {
			this.#duplex = target.current() && context.state === "running" ? target : undefined;
			this.#select();
		};
		context.addEventListener("statechange", update, { signal });
		signal.addEventListener("abort", update, { once: true });
		update();
	}
	renderer(target?: Target) {
		this.#player = target;
		this.#select();
	}
	#select() {
		const target = this.#player ?? this.#duplex;
		if (this.#target?.key === target?.key && this.#target?.context === target?.context) return;
		this.#target = target;
		this.#destinationIds.clear();
		this.#emit();
		if (target && this.#status !== "idle" && visible()) void this.refresh();
	}
	#currentOutput() {
		const target = this.#target;
		if (!target || !visible() || this.#busy || this.#confirming || !view(target)) return;
		const renderer = sink(target);
		if (!renderer || this.#binding.has(renderer) || this.outputBlocked(renderer)) return;
		const id = (renderer as { sinkId?: unknown }).sinkId;
		if (typeof id !== "string" || !id || id === "default" || !this.#destinationIds.has(id)) return;
		return this.#entries.find((row) => row.kind === "output" && row.id === id && row.named)?.label;
	}
	#port(signal: AbortSignal, current: () => boolean, kind: DeviceKind): DevicePort {
		const usable = () => !signal.aborted && current();
		const allowed = (action: DeviceAction) =>
			kind === "input" ? action === "input" || action === "start-voice" : action === "output" || action === "picker";
		const port = Object.assign(new EventTarget(), {
			snapshot: (scope?: DeviceScope): DeviceSnapshot => {
				const live = usable();
				const state = this.snapshot(kind === "input" && live ? scope : undefined);
				return {
					...state,
					...(live && kind === "output" ? { currentOutput: this.#currentOutput() } : {}),
					status: live ? state.status : "stale",
					devices: live ? state.devices.filter((row) => row.kind === kind) : [],
					canPick: live && kind === "output" && state.canPick,
					canSelectOutput: live && kind === "output" && state.canSelectOutput,
					canPlay: false,
				};
			},
			refresh: () => (usable() ? this.refresh() : Promise.resolve<DeviceStatus>("stale")),
			offer: (action: DeviceAction, scope: DeviceScope, handle?: string) => {
				const run = usable() && allowed(action) ? this.offer(action, scope, handle) : undefined;
				return run ? (event: Event) => (usable() ? run(event) : Promise.resolve<DeviceStatus>("stale")) : undefined;
			},
			activate: (action: DeviceAction, event: Event, handle?: string, scope?: DeviceScope) =>
				usable() && allowed(action)
					? this.activate(action, event, handle, scope)
					: Promise.resolve<DeviceStatus>("stale"),
		});
		this.addEventListener("change", () => port.dispatchEvent(new Event("change")), { signal });
		return port;
	}
	provider(signal: AbortSignal, current: () => boolean): ProviderDevices {
		return Object.assign(this.#port(signal, current, "input"), {
			attachVoice: (adapter: VoiceDevices, owner: AbortSignal) => {
				if (!current() || signal.aborted || owner.aborted) return;
				const record: Voice = { adapter, version: 0 };
				this.#voices.add(record);
				AbortSignal.any([signal, owner]).addEventListener(
					"abort",
					() => {
						this.#voices.delete(record);
						this.#emit();
					},
					{ once: true },
				);
				this.#emit();
			},
			changed: (scope: DeviceScope) => {
				const record = this.#voice(scope);
				if (!record || signal.aborted || !current()) return;
				record.version++;
				this.#emit();
			},
			captured: (scope: DeviceScope, deviceId?: string) => {
				const record = this.#voice(scope);
				if (!record || signal.aborted || !current()) return;
				record.captured = deviceId || undefined;
				record.version++;
				this.#emit();
				void this.refresh();
			},
		});
	}
	client(signal: AbortSignal, current: () => boolean, prepare: () => void): ClientDevices {
		return Object.assign(this.#port(signal, current, "output"), {
			prepare: (event: Event) => {
				if (signal.aborted || !current()) return Promise.resolve<DeviceStatus>("stale");
				if (!trusted(event)) return Promise.resolve<DeviceStatus>("gesture");
				prepare();
				return this.refresh();
			},
			attachResume: (adapter: QueueResume, owner: AbortSignal) => {
				if (!current() || signal.aborted || owner.aborted || this.#queue) return;
				this.#queue = adapter;
				AbortSignal.any([signal, owner]).addEventListener(
					"abort",
					() => {
						if (this.#queue === adapter) {
							this.#queue = undefined;
							this.#emit();
						}
					},
					{ once: true },
				);
				this.#emit();
			},
			attachPlayer: (offer: Offer, owner: AbortSignal, scope?: DeviceScope) => {
				if (!current() || signal.aborted || owner.aborted || this.#offer) return;
				this.#offer = offer;
				this.#playerScope = scope;
				AbortSignal.any([signal, owner]).addEventListener(
					"abort",
					() => {
						if (this.#offer === offer) {
							this.#offer = undefined;
							this.#playerScope = undefined;
							this.#emit();
						}
					},
					{ once: true },
				);
				this.#emit();
			},
		});
	}
}
