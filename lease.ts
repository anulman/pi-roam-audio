import type {
	AudioClient,
	NativeRoute,
	OutputLoss,
	PcmStream,
	SharedOutput,
	SharedTrack,
	StartRequest,
} from "./contract.web.ts";
import { captureDiagnostics, diag } from "./diagnostics.ts";
import { followOutput, sessionInterrupted, systemPaused } from "./hold.ts";
import { playbackLane } from "./lane.ts";
import { session, startRequests } from "./request.ts";
import { streamLane } from "./stream.ts";

type Lane = ReturnType<typeof playbackLane> & {
	position?: () => number;
	hold?: (value: boolean) => void;
	scheduled?: () => boolean;
	adopt?: () => void;
};
type Switch = {
	token: StartRequest;
	gain: GainNode;
	retire: () => void;
	valid: () => boolean;
	candidate?: SharedTrack;
};
function paused() {
	try {
		return globalThis.navigator?.mediaSession?.playbackState === "paused";
	} catch {
		return false;
	}
}
function notify(fn: () => void) {
	try {
		fn();
	} catch {
		return;
	}
}

export function offerOutput(
	context: AudioContext,
	client: AudioClient,
	budget: { decoding: boolean },
	done: () => void,
	mutedPlayback?: () => AbortSignal | undefined,
	current: () => boolean = () => true,
) {
	const lifetime = new AbortController();
	const { signal } = lifetime;
	const trace = captureDiagnostics();
	trace("audio.attach");
	const contextState = () =>
		diag(
			context.state === "running"
				? "audio.lease.running"
				: context.state === "closed"
					? "audio.lease.closed"
					: String(context.state) === "interrupted"
						? "audio.lease.interrupted"
						: "audio.lease.suspended",
		);
	contextState();
	let nativeRoute: NativeRoute | undefined;
	let nativeView: Window | undefined;
	let track: SharedTrack | undefined;
	let interrupt: ((reason: OutputLoss) => void) | undefined;
	let watch: ReturnType<typeof followOutput> | undefined;
	let epoch = 0;
	let settleStartup: (value: number) => void;
	const startupEpoch = new Promise<number>((resolve) => {
		let first = true;
		settleStartup = (value) => {
			if (!first) return;
			first = false;
			trace(value < 0 ? "audio.abort-startup" : "audio.first-running");
			resolve(value);
		};
	});
	let preparing: AbortController | undefined;
	let pending: Switch | undefined;
	let requestSwitch: SharedOutput["requestSwitch"];
	let clearRemote: (() => void) | undefined;
	let observe: (() => void) | undefined;
	const requests = startRequests(context, () => !signal.aborted && current(), mutedPlayback);
	const ready = () =>
		!signal.aborted && document.visibilityState === "visible" && context.state === "running" && !sessionInterrupted();
	function observeStartup() {
		if (
			signal.aborted ||
			document.visibilityState !== "visible" ||
			sessionInterrupted() ||
			String(context.state) === "interrupted"
		)
			settleStartup(-1);
		else if (context.state === "running") settleStartup(epoch);
	}
	function lost(reason: OutputLoss) {
		diag("audio.track-loss");
		requests.cancel();
		epoch++;
		interrupt?.(reason);
	}
	function check(tap: boolean) {
		observeStartup();
		if (context.state !== "running" || sessionInterrupted()) nativeRoute?.dispose();
		if (context.state !== "running") {
			preparing?.abort();
			clearRemote?.();
			requests.cancel();
			epoch++;
			diag("audio.lease.epoch-loss");
		}
		if (watch) return watch.check(tap);
		if (context.state !== "running") interrupt?.("interrupted");
		return true;
	}
	function changed() {
		contextState();
		requests.cancel();
		if (context.state === "closed") revoke();
		else check(false);
	}
	function visibility() {
		diag(document.visibilityState === "visible" ? "audio.hide.return" : "audio.hide");
		observe?.();
		preparing?.abort();
		requests.cancel();
		if (document.visibilityState !== "visible") {
			settleStartup(-1);
			epoch++;
			diag("audio.lease.epoch-hide");
		}
		if (watch) watch.visibility();
		else changed();
	}
	function revoke() {
		if (signal.aborted) return;
		diag("audio.revoke");
		lifetime.abort();
		settleStartup(-1);
		nativeRoute?.dispose();
		preparing?.abort();
		context.removeEventListener("statechange", changed);
		document.removeEventListener("visibilitychange", visibility);
		window.removeEventListener("pagehide", revoke);
		lost("closed");
		track?.dispose();
		done();
		notify(() => client.closed(output));
	}
	function native(element: HTMLAudioElement): NativeRoute | undefined {
		if (nativeRoute || track || budget.decoding || !ready() || !current()) {
			trace("audio.native-denied.busy");
			return;
		}
		const owner = element.ownerDocument;
		const view = owner?.defaultView;
		if (
			!view ||
			view.document !== owner ||
			!(element instanceof view.HTMLAudioElement) ||
			!element.paused ||
			element.srcObject ||
			element.hasAttribute("src") ||
			element.readyState !== 0 ||
			element.networkState !== 0 ||
			element.querySelector("source") ||
			element.autoplay
		) {
			trace("audio.native-denied.element");
			return;
		}
		const lifetime = new AbortController();
		let source: MediaElementAudioSourceNode | undefined;
		let node: GainNode | undefined;
		function dispose() {
			if (lifetime.signal.aborted) return;
			notify(() => element.pause());
			notify(() => source?.disconnect());
			notify(() => node?.disconnect());
			if (nativeRoute === route) {
				diag("audio.native-cut");
				nativeRoute = undefined;
				nativeView = undefined;
				requests.cancel();
			}
			lifetime.abort();
		}
		const route: NativeRoute = Object.freeze({
			signal: lifetime.signal,
			dispose,
			gain(value: number) {
				if (nativeRoute !== route || !node || !Number.isFinite(value) || value < 0 || value > 1) return false;
				if (!current() || context.state !== "running" || sessionInterrupted()) {
					dispose();
					return false;
				}
				try {
					node.gain.setTargetAtTime(value, context.currentTime, value < 1 ? 0.012 : 0.085);
					diag(value < 1 ? "audio.duck" : "audio.rise");
					return true;
				} catch {
					dispose();
					return false;
				}
			},
		});
		try {
			source = context.createMediaElementSource(element);
			node = context.createGain();
			source.connect(node);
			node.connect(context.destination);
			const options = { signal: lifetime.signal };
			view.addEventListener("pagehide", dispose, options);
			session()?.addEventListener?.(
				"statechange",
				() => {
					if (sessionInterrupted()) dispose();
				},
				options,
			);
			trace("audio.bind-native");
			nativeRoute = route;
			nativeView = view;
			return route;
		} catch {
			trace("audio.native-denied.graph");
			dispose();
			return;
		}
	}
	async function stream(
		source: PcmStream,
		command: AbortSignal,
		request?: object,
		offset = 0,
		primerPaused = false,
	): Promise<SharedTrack> {
		const handoff = pending && pending.token === request ? pending : undefined;
		const primer = request === undefined ? primerPaused && paused() : requests.primer(request);
		if (
			nativeRoute ||
			(handoff ? !handoff.valid() : track) ||
			budget.decoding ||
			command.aborted ||
			!current() ||
			(request === undefined ? !ready() : !requests.decode(command, request))
		)
			throw Error("Unavailable");
		const controller = new AbortController();
		const token = (request as StartRequest | undefined)?.signal;
		const abort = () => controller.abort();
		const canceled = new Promise<never>((_, reject) =>
			controller.signal.addEventListener("abort", () => reject(Error("Stream canceled")), { once: true }),
		);
		command.addEventListener("abort", abort);
		token?.addEventListener("abort", abort);
		budget.decoding = true;
		preparing = controller;
		let lane: Awaited<ReturnType<typeof streamLane>> | undefined;
		try {
			lane = await Promise.race([
				streamLane(
					context,
					source,
					offset,
					controller,
					() => {
						observe?.();
						return !signal.aborted && current();
					},
					() => lost("blocked"),
					handoff?.gain,
				),
				canceled,
			]);
			if (
				controller.signal.aborted ||
				!current() ||
				(request === undefined ? !ready() : !requests.decoded(command, request))
			)
				throw Error("Unavailable");
			return attach(lane, lane.duration, command, request, primer, handoff);
		} catch (error) {
			controller.abort();
			lane?.laneDispose();
			if (request !== undefined) requests.failed(command, request, false);
			throw error;
		} finally {
			preparing = undefined;
			budget.decoding = false;
			command.removeEventListener("abort", abort);
			token?.removeEventListener("abort", abort);
		}
	}
	async function decode(
		data: ArrayBuffer,
		signal: AbortSignal,
		request?: object,
		primerPaused = false,
	): Promise<SharedTrack> {
		const primer = request === undefined ? primerPaused && paused() : requests.primer(request);
		if (
			nativeRoute ||
			track ||
			budget.decoding ||
			signal.aborted ||
			!data.byteLength ||
			data.byteLength > 32 * 1024 * 1024 ||
			(request === undefined ? !ready() : !requests.decode(signal, request))
		)
			throw Error("Unavailable");
		const generation = epoch;
		budget.decoding = true;
		let pcm: AudioBuffer | undefined;
		try {
			pcm = await context.decodeAudioData(data);
		} catch (error) {
			if (request !== undefined)
				requests.failed(signal, request, error instanceof DOMException && error.name === "EncodingError");
			throw error;
		} finally {
			budget.decoding = false;
		}
		if (
			(request === undefined ? !ready() : !requests.decoded(signal, request)) ||
			epoch !== generation ||
			signal.aborted ||
			pcm.numberOfChannels > 2 ||
			pcm.length * pcm.numberOfChannels * 4 > 64 * 1024 * 1024 ||
			!(pcm.duration > 0)
		)
			throw Error("Unavailable");
		const duration = pcm.duration;
		const lane = playbackLane(context, pcm);
		pcm = undefined;
		return attach(lane, duration, signal, request, primer);
	}
	function attach(
		lane: Lane,
		duration: number,
		signal: AbortSignal,
		request: object | undefined,
		primer: boolean,
		handoff?: Switch,
	): SharedTrack {
		let remote: AbortController | undefined;
		let sameRoute: (() => boolean) | undefined;
		let terminal = false;
		let level: number | undefined;
		const observePause = () => {
			if (!paused()) primer = false;
		};
		function clear() {
			remote?.abort();
			remote = undefined;
			sameRoute = undefined;
		}
		function offer(active: SharedTrack, command: AbortSignal, ended: boolean | "resume" = false) {
			if (
				active !== handle ||
				track !== handle ||
				signal.aborted ||
				command === signal ||
				watch?.waiting() ||
				pending ||
				budget.decoding
			)
				return;
			const resume = ended === "resume";
			const running = () => playing && position() < duration && (!lane.scheduled || lane.scheduled());
			if (resume ? !sameRoute?.() : ended ? !terminal : !running()) return;
			terminal = false;
			observePause();
			const token = requests.requestStart(command, primer);
			if (!token) return;
			const change: Switch = {
				token,
				gain: lane.gainNode(),
				retire: () => retire(true),
				valid: () =>
					pending === change &&
					track === handle &&
					!signal.aborted &&
					!watch?.waiting() &&
					(resume ? !!sameRoute?.() : ended || running()),
			};
			pending = change;
			token.signal.addEventListener(
				"abort",
				() => {
					if (pending !== change) return;
					pending = undefined;
					change.candidate?.dispose();
				},
				{ once: true },
			);
			return token;
		}
		function install() {
			track = handle;
			requestSwitch = offer;
			clearRemote = clear;
			observe = observePause;
			interrupt = (reason) => {
				const callback = stopped;
				pause();
				if (callback) notify(() => callback(reason));
			};
		}

		let playing = false;
		let start = 0,
			offset = 0;
		let stopped: ((reason?: OutputLoss) => void) | undefined;
		const position = () =>
			playing && lane.position
				? lane.position()
				: Math.min(duration, offset + (playing ? Math.max(0, context.currentTime - start) : 0));
		function pause(explicit = false) {
			if (track !== handle) {
				if (handoff && pending === handoff) requests.cancel();
				return;
			}
			clear();
			terminal = false;
			if (
				explicit === true &&
				playing &&
				!watch?.waiting() &&
				context.state === "running" &&
				!sessionInterrupted() &&
				position() < duration
			) {
				remote = new AbortController();
				primer = paused();
				try {
					const route = session(),
						mode = route?.type,
						media = globalThis.navigator?.mediaSession;
					const authority = mode === "playback" ? mutedPlayback?.() : undefined;
					sameRoute = () => {
						try {
							return (
								session() === route &&
								route?.type === mode &&
								globalThis.navigator?.mediaSession === media &&
								(mode !== "playback" || (!!authority && !authority.aborted && mutedPlayback?.() === authority))
							);
						} catch {
							return false;
						}
					};
					const options = { once: true, signal: remote.signal };
					route?.addEventListener?.("statechange", clear, options);
					authority?.addEventListener("abort", clear, options);
				} catch {
					clear();
				}
			} else primer = false;
			requests.cancel();
			if (!playing) return;
			watch?.clear();
			watch = undefined;
			offset = position();
			playing = false;
			stopped = undefined;
			lane.laneCut();
		}
		function retire(keepGain: boolean) {
			pause();
			lane.laneDispose(keepGain);
			interrupt = undefined;
			requestSwitch = undefined;
			clearRemote = undefined;
			observe = undefined;
			track = undefined;
			signal.removeEventListener("abort", dispose);
		}
		function dispose() {
			if (handoff) {
				const parent = handoff;
				handoff = undefined;
				signal.removeEventListener("abort", dispose);
				lane.laneDispose();
				if (pending === parent) requests.cancel();
				return;
			}
			if (track === handle) retire(false);
		}
		const handle: SharedTrack = {
			duration,
			position,
			pause,
			dispose,
			gain(value) {
				if (handoff) {
					if (pending !== handoff || !Number.isFinite(value) || value < 0 || value > 1) return false;
					level = value;
					return true;
				}
				return track === handle && lane.laneGain(value, context.currentTime, value < 1 ? 0.012 : 0.085);
			},
			quiet(value) {
				handle.gain?.(value ? 0.2 : 1);
			},
			play(at, ended, interrupted, holding, permit) {
				if (
					(handoff ? !handoff.valid() : track !== handle || !!pending) ||
					playing ||
					signal.aborted ||
					!Number.isFinite(at) ||
					at < 0 ||
					at >= duration ||
					(request === undefined
						? permit !== undefined || !ready()
						: permit !== request || !requests.play(signal, request))
				)
					return false;
				request = undefined;
				clear();
				terminal = false;
				observePause();
				offset = at;
				start = context.currentTime;
				stopped = interrupted;
				playing = true;
				const ok = lane.laneStart(0, at, () => {
					if (context.state !== "running" || watch?.waiting()) {
						lost("ended");
						return;
					}
					watch?.clear();
					watch = undefined;
					playing = false;
					stopped = undefined;
					offset = duration;
					terminal = !pending;
					requests.cancel();
					notify(ended);
					terminal = false;
				});
				if (!ok) {
					if (handoff) {
						pending = undefined;
						dispose();
					} else pause();
					return false;
				}
				if (handoff) {
					const previous = handoff;
					handoff = undefined;
					pending = undefined;
					previous.retire();
					lane.adopt?.();
					install();
					if (level !== undefined) handle.gain?.(level);
				}
				watch = followOutput(
					context,
					(value) => {
						lane.hold?.(value);
						if (playing) notify(() => holding?.(value));
					},
					lost,
					mutedPlayback,
				);
				return true;
			},
		};
		if (handoff) handoff.candidate = handle;
		else install();
		signal.addEventListener("abort", dispose, { once: true });
		return Object.freeze(handle);
	}
	const output: SharedOutput = Object.freeze({
		startupEpoch,
		sampleRate: context.sampleRate,
		get available() {
			return ready();
		},
		get epoch() {
			return !signal.aborted && context.state === "running" ? epoch : -1;
		},
		requestStart(command: AbortSignal, primerPaused?: boolean) {
			if (track || budget.decoding) {
				requests.cancel();
				return;
			}
			const start = requests.requestStart(command, primerPaused, nativeView);
			diag(start ? "audio.request-start" : "audio.request-start.denied");
			return start;
		},
		requestSwitch: (active: SharedTrack, command: AbortSignal, ended?: boolean | "resume") =>
			requestSwitch?.(active, command, ended),
		usePrepared(command: AbortSignal, token: object) {
			const ok = !pending && requests.prepared(command, token);
			diag(ok ? "audio.use-prepared" : "audio.use-prepared.denied");
			return ok;
		},
		native,
		stream,
		decode,
		revoke,
	});
	observeStartup();
	notify(() =>
		session()?.addEventListener?.(
			"statechange",
			() => {
				if (sessionInterrupted()) {
					settleStartup(-1);
					epoch++;
				}
			},
			{ signal },
		),
	);
	context.addEventListener("statechange", changed);
	document.addEventListener("visibilitychange", visibility);
	window.addEventListener("pagehide", revoke);
	return {
		output,
		signal,
		revoke,
		beforeResume(explicit: boolean) {
			if (signal.aborted) return true;
			const ok = check(explicit);
			if (sessionInterrupted() || String(context.state) === "interrupted") return false;
			if (explicit) return document.visibilityState === "visible";
			return ok && context.state === "running" && !systemPaused();
		},
	};
}
