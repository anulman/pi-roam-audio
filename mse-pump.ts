import { beginRefill, diag, diagnosticScope, refill as trace } from "./diagnostics.ts";
import type { openFlac } from "./mse-flac.ts";
import { supportedRate } from "./rate.ts";

export type StreamStage = "header" | "init" | "frames" | "append" | "submitted";
export const codec = 'audio/mp4; codecs="fLaC"';
export type Clock = EventTarget &
	Pick<HTMLAudioElement, "currentTime" | "paused" | "seeking" | "readyState" | "ended" | "playbackRate">;
export type Pump = {
	audio: Clock;
	consumed?: () => number;
	available: () => boolean;
	promote: () => ReturnType<typeof openFlac>;
	silence: (restoring: () => boolean) => void | Promise<void>;
	cue: (end: number | undefined) => void;
};
const managedQueue = Object.freeze({ ahead: 0.34, refill: 0.27 });

export class Demand extends EventTarget {
	get gain() {
		return this.#level;
	}
	get speech() {
		return this.#speech;
	}
	held = false;

	#level = 1;
	level(value: number) {
		if (value === this.#level) return;
		this.#level = value;
		this.dispatchEvent(new Event("level"));
	}
	#speech = false;
	voice(active: boolean) {
		if (this.#speech === active) return;
		this.#speech = active;
		this.dispatchEvent(new Event("voice"));
	}
	readonly policy = managedQueue;
	lead(rate: number, key: keyof typeof managedQueue) {
		return this.policy[key] * (supportedRate(rate) ? rate : 1);
	}
	prerollThreshold(at: number) {
		if (!this.#speech) return managedQueue.ahead;
		return at < 0.1 ? 0.142 : 0.124;
	}
}
function update(buffer: SourceBuffer, signal: AbortSignal, action: () => void) {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const scope = new AbortController();
		const end = (event: Event) => {
			scope.abort();
			if (event.type === "updateend") resolve();
			else reject(Error("Invalid media update"));
		};
		for (const event of ["updateend", "error", "abort"])
			buffer.addEventListener(event, end, { signal: scope.signal });
		signal.addEventListener("abort", end, { signal: scope.signal });
		try {
			action();
		} catch (error) {
			scope.abort();
			reject(error);
		}
	});
}
function covering(ranges: TimeRanges, time: number) {
	for (let i = 0; i < ranges.length; i++)
		if (ranges.start(i) <= time + 0.00005 && ranges.end(i) > time) return ranges.end(i);
	return time;
}
function coverage(audio: Clock, ranges: TimeRanges) {
	trace(
		audio.readyState >= 3
			? "audio.cover.future"
			: audio.readyState === 2
				? "audio.cover.current"
				: "audio.cover.no-data",
	);
	const at = audio.currentTime;

	for (let i = 0; i < ranges.length; i++) {
		if (ranges.start(i) > at) return trace("audio.cover.gap");
		if (ranges.end(i) > at) return trace("audio.cover.covered");
	}
	trace("audio.cover.empty");
}
export async function pump(
	source: MediaSource,
	{ audio, promote, available, silence, cue, consumed }: Pump,
	life: AbortSignal,
	failed: () => void,
	stage: (name: StreamStage) => void,
	level: (() => number) | undefined,
	playlist: Demand,
	initial: number,
) {
	let restore = initial;
	let landing = false;
	if (restore) {
		const supersede = () => {
			restore = 0;
			landing = false;
		};
		playlist.addEventListener("seek", supersede, { once: true, signal: life });
		audio.addEventListener(
			"seeking",
			() => {
				restore = 0;
			},
			{ once: true, signal: life },
		);
	}
	stage("header");
	const track = await promote();
	life.throwIfAborted();
	stage("init");
	const buffer = source.addSourceBuffer(codec);
	source.duration = track.duration;
	await update(buffer, life, () => buffer.appendBuffer(track.config));
	buffer.appendWindowEnd = track.duration + 0.001;
	let task: AbortController | undefined;
	let trim: number | undefined;
	let dirty = false;
	let submitted = false;
	restore = Math.min(restore, Math.max(0, track.duration - 0.0001));
	let seeking = false;
	let discard = false;
	let priming = false;

	let filled = false;
	let preroll = false;
	let entered = false;
	const waiting = new WeakMap<AbortSignal, number>();
	const afterWait = () => {
		const scope = diagnosticScope();
		return scope && waiting.has(scope);
	};

	audio.addEventListener(
		"cue",
		() => {
			if (audio.seeking || audio.paused || seeking || discard) return;
			trace("audio.wake.cue");
			if (afterWait()) trace("audio.after.cue");
			if (!entered) {
				entered = true;
				diag("audio.stream.cue");
			}
			wake();
		},
		{ signal: life },
	);
	const run = async (signal: AbortSignal) => {
		while (!signal.aborted) {
			if (trim !== undefined) {
				const at = trim;
				trim = undefined;
				if (!discard && !seeking && covering(buffer.buffered, at) > at + playlist.policy.ahead + 0.04) {
					await update(buffer, life, () => buffer.remove(at + playlist.policy.refill, Infinity));
					continue;
				}
			}

			if (seeking || discard) {
				filled = entered = preroll = false;
				cue(undefined);
				priming = seeking;
				seeking = false;
				discard = false;
				if (level && buffer.buffered.length) {
					await update(buffer, life, () => buffer.remove(0, Infinity));
					continue;
				}
			}
			if (playlist.held || audio.playbackRate === 0 || (audio.paused && !priming && !audio.seeking)) {
				trace("audio.pump.paused");
				return;
			}
			const now = Math.max(
				0,
				Math.min(track.duration - 0.0001, restore || Math.max(consumed?.() ?? 0, audio.currentTime)),
			);
			const end = covering(buffer.buffered, now);
			if (end >= track.duration - 0.00005) {
				trace("audio.pump.ended");
				if (source.readyState === "open") source.endOfStream();
				return;
			}
			const policy = playlist.policy;
			const needPreroll = level && !audio.paused && audio.readyState < 3;
			if (needPreroll && !preroll && end - now >= playlist.prerollThreshold(now) && end - now < policy.ahead) {
				preroll = true;
				diag("audio.stream.preroll");
			}
			const ahead = level ? playlist.lead(audio.playbackRate, "ahead") : audio.paused ? 0.6 : 4;
			if (end - now >= ahead) {
				priming = false;
				if (filled) trace("audio.pump.full");
				if (afterWait()) trace("audio.after.full");
				if (!filled) {
					filled = true;
					diag("audio.stream.filled");
				}
				if (audio.paused) track.reset();
				if (level && !audio.paused) cue(end);
				return;
			}
			if (!submitted) stage("frames");
			const got = beginRefill("audio.pending.segment", signal);
			if (filled) trace("audio.segment.need");
			if (afterWait()) trace("audio.after.need");
			let segment: Awaited<ReturnType<typeof track.segment>>;
			try {
				segment = await track.segment(end, signal, filled, restore > 0, !audio.paused);
				signal.throwIfAborted();
				got?.(filled ? "audio.segment.ready" : undefined);
			} catch (error) {
				got?.(signal.aborted ? "audio.pump.aborted" : "audio.pump.failed");
				throw error;
			}
			const ranges = buffer.buffered;
			if (ranges.length && ranges.start(0) < now - 8) await update(buffer, life, () => buffer.remove(0, now - 4));
			if (ranges.length && ranges.end(ranges.length - 1) > now + 10)
				await update(buffer, life, () => buffer.remove(now + 7, Infinity));
			signal.throwIfAborted();
			if (!submitted) stage("append");
			signal.throwIfAborted();
			if (restore && segment.start === 0) {
				const silenced = silence(() => !!restore);
				if (silenced) await silenced;
				signal.throwIfAborted();
			}
			const appended = beginRefill("audio.pending.append", signal);
			if (filled) trace("audio.append.request");
			try {
				try {
					await update(buffer, life, () => buffer.appendBuffer(segment.data));
				} catch (error) {
					if (!(error instanceof DOMException) || error.name !== "QuotaExceededError" || now < 1) throw error;
					trace("audio.append.quota");
					await update(buffer, life, () => buffer.remove(0, now - 1));
					signal.throwIfAborted();
					await update(buffer, life, () => buffer.appendBuffer(segment.data));
				}
			} catch (error) {
				appended?.(signal.aborted ? "audio.append.aborted" : "audio.append.failed");
				throw error;
			}
			appended?.(
				signal.aborted ? "audio.append.superseded" : filled ? "audio.append.done" : undefined,
				signal.aborted ? undefined : "audio.more.append",
			);
			if (!signal.aborted && afterWait()) {
				trace("audio.after.submitted");
				coverage(audio, buffer.buffered);
			}
			signal.throwIfAborted();
			if (restore > 0) {
				if (audio.paused || audio.seeking) return;
				if (covering(buffer.buffered, restore) <= restore) throw Error("Missing start position");
				const target = restore;
				landing = true;
				restore = 0;
				audio.currentTime = target;
			}
			if (!submitted) {
				submitted = true;
				stage("submitted");
			}
			if (segment.last && covering(buffer.buffered, now) >= track.duration - 0.00005) {
				source.endOfStream();
				return;
			}
		}
	};
	const wake = () => {
		if (life.aborted || (trim === undefined && (playlist.held || !available()))) return;
		if (task) {
			trace("audio.pump.busy");
			dirty = true;
			return;
		}
		dirty = false;
		if (filled) trace("audio.pump.run");
		const attempt = new AbortController();
		task = attempt;
		const signal = AbortSignal.any([life, attempt.signal]);
		void run(signal)
			.catch(() => {
				trace(signal.aborted ? "audio.pump.aborted" : "audio.pump.failed");
				if (!signal.aborted) failed();
			})
			.finally(() => {
				task = undefined;
				if (dirty) {
					trace("audio.pump.queued");
					wake();
				}
			});
	};
	playlist.addEventListener(
		"hold",
		() => {
			dirty = false;
			task?.abort();
			track.reset();
		},
		{ signal: life },
	);
	if (level) {
		playlist.addEventListener("voice", wake, { signal: life });
		playlist.addEventListener(
			"level",
			() => {
				if (!audio.paused || audio.ended) return;
				discard = true;
				track.reset();
				task?.abort();
				wake();
			},
			{ signal: life },
		);
	}
	audio.addEventListener("play", wake, { signal: life });
	playlist.addEventListener("resume", wake, { signal: life });
	audio.addEventListener(
		"ratechange",
		() => {
			if (level && audio.playbackRate === 0) trim = audio.currentTime;
			wake();
		},
		{ signal: life },
	);
	for (const name of ["playing", "waiting", "timeupdate", "seeked"] as const)
		audio.addEventListener(
			name,
			() => {
				if (name === "seeked") landing = false;
				const scope = diagnosticScope();
				if (scope) {
					trace(`audio.wake.${name}`);
					if (name === "waiting" && submitted && !audio.seeking) {
						waiting.set(scope, audio.currentTime);
						trace("audio.after.wait");
					} else if (name === "timeupdate" && !audio.seeking) {
						const at = waiting.get(scope);
						if (at !== undefined) {
							if (audio.currentTime > at) {
								trace("audio.after.advanced");
								waiting.delete(scope);
							} else trace("audio.after.stayed");
						}
					}
				}
				wake();
			},
			{ signal: life },
		);
	audio.addEventListener(
		"seeking",
		() => {
			if (landing) {
				landing = false;
				return;
			}
			trace("audio.pump.seek");
			const scope = diagnosticScope();
			if (scope) waiting.delete(scope);
			seeking = true;
			track.reset();
			task?.abort();
			wake();
		},
		{ signal: life },
	);
	audio.addEventListener(
		"pause",
		() => {
			const scope = diagnosticScope();
			if (scope) waiting.delete(scope);
			track.reset();
			task?.abort();
			if (level && audio.paused) {
				trim = audio.currentTime;
				wake();
			}
		},
		{ signal: life },
	);
	source.addEventListener(
		"startstreaming",
		() => {
			trace("audio.wake.startstreaming");
			wake();
		},
		{ signal: life },
	);
	wake();
}
