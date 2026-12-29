import type { AudioClient, OutputLoss, SharedOutput, SharedTrack } from "./contract.web.ts";
import { followOutput, sessionInterrupted, systemPaused } from "./hold.ts";
import { playbackLane } from "./lane.ts";
import { startRequests } from "./request.ts";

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
	let track: SharedTrack | undefined;
	let interrupt: ((reason: OutputLoss) => void) | undefined;
	let watch: ReturnType<typeof followOutput> | undefined;
	let epoch = 0;
	const requests = startRequests(context, () => !signal.aborted && current(), mutedPlayback);
	const ready = () =>
		!signal.aborted && document.visibilityState === "visible" && context.state === "running" && !sessionInterrupted();
	function lost(reason: OutputLoss) {
		requests.cancel();
		epoch++;
		interrupt?.(reason);
	}
	function check(tap: boolean) {
		if (context.state !== "running") {
			requests.cancel();
			epoch++;
		}
		if (watch) return watch.check(tap);
		if (context.state !== "running") interrupt?.("interrupted");
		return true;
	}
	function changed() {
		requests.cancel();
		if (context.state === "closed") revoke();
		else check(false);
	}
	function visibility() {
		requests.cancel();
		if (document.visibilityState !== "visible") epoch++;
		if (watch) watch.visibility();
		else changed();
	}
	function revoke() {
		if (signal.aborted) return;
		lifetime.abort();
		context.removeEventListener("statechange", changed);
		document.removeEventListener("visibilitychange", visibility);
		window.removeEventListener("pagehide", revoke);
		lost("closed");
		track?.dispose();
		done();
		notify(() => client.closed(output));
	}
	async function decode(data: ArrayBuffer, signal: AbortSignal, request?: object): Promise<SharedTrack> {
		if (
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
		let playing = false;
		let start = 0,
			offset = 0;
		let stopped: ((reason?: OutputLoss) => void) | undefined;
		const position = () => Math.min(duration, offset + (playing ? Math.max(0, context.currentTime - start) : 0));
		function pause() {
			if (request !== undefined && track === handle) requests.cancel();
			if (!playing) return;
			watch?.clear();
			watch = undefined;
			offset = position();
			playing = false;
			stopped = undefined;
			lane.laneCut();
		}
		function dispose() {
			if (track !== handle) return;
			pause();
			lane.laneDispose();
			interrupt = undefined;
			track = undefined;
			signal.removeEventListener("abort", dispose);
		}
		const handle: SharedTrack = {
			duration,
			position,
			pause,
			dispose,
			gain(value) {
				return track === handle && lane.laneGain(value, context.currentTime, value < 1 ? 0.012 : 0.085);
			},
			quiet(value) {
				handle.gain?.(value ? 0.2 : 1);
			},
			play(at, ended, interrupted, holding, permit) {
				if (
					track !== handle ||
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
				offset = at;
				start = context.currentTime;
				stopped = interrupted;
				playing = true;
				watch = followOutput(context, (value) => notify(() => holding?.(value)), lost, mutedPlayback);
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
					notify(ended);
				});
				if (!ok) pause();
				return ok;
			},
		};
		track = handle;
		interrupt = (reason) => {
			const callback = stopped;
			pause();
			if (callback) notify(() => callback(reason));
		};
		signal.addEventListener("abort", dispose, { once: true });
		return Object.freeze(handle);
	}
	const output: SharedOutput = Object.freeze({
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
			return requests.requestStart(command, primerPaused);
		},
		usePrepared: requests.usePrepared,
		decode,
		revoke,
	});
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
