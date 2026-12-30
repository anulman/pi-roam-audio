import { beginRefill, diag, diagnosticScope, refill as trace } from "./diagnostics.ts";
import type { MediaFile, Selection } from "./driver-contract.ts";
import { openFlac } from "./mse-flac.ts";
import { type Chunk, raw } from "./mse-read.ts";

export type StreamStage = "header" | "init" | "frames" | "append" | "submitted";
export class UnsupportedStream extends Error {}

const codec = 'audio/mp4; codecs="fLaC"';
const managed = () => (window as Window & { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
function engine(mime: string) {
	if (mime !== "audio/flac") return;
	for (const type of [globalThis.MediaSource, managed()]) if (type?.isTypeSupported(codec)) return type;
}
class Slot {
	readonly file: MediaFile;
	readonly live = new AbortController();
	#first?: Chunk;
	#warm?: AbortController;
	#initial?: Promise<Chunk>;
	#tried = false;
	constructor(file: MediaFile) {
		this.file = file;
	}
	async #head(signal: AbortSignal, warm = false) {
		const reader = raw(this.file, 0, signal, warm ? "warm" : "current");
		try {
			const result = await reader.read();
			signal.throwIfAborted();
			if (result.done) throw Error("Empty provider");
			this.#first = result.value;
			return result.value;
		} finally {
			await reader.cancel().catch(() => {});
		}
	}
	warm() {
		if (this.#first || this.#tried || this.live.signal.aborted) return;
		this.#tried = true;
		const warm = new AbortController();
		this.#warm = warm;
		const signal = AbortSignal.any([warm.signal, this.live.signal]);
		const attempt = this.#head(signal, true);
		this.#initial = attempt;
		void attempt
			.catch(() => {})
			.finally(() => {
				if (this.#initial === attempt) this.#initial = undefined;
			});
	}
	park() {
		if (this.#warm) {
			this.#warm.abort();
			this.#warm = undefined;
			this.#initial = undefined;
			this.#tried = !!this.#first;
		}
	}
	async promote(signal: AbortSignal, level?: () => number) {
		const previous = this.#initial;
		if (previous) {
			trace("audio.slot.waiting");
			const warm = this.#warm;
			const cancel = () => {
				if (this.#warm === warm) this.park();
			};
			signal.addEventListener("abort", cancel, { once: true });
			try {
				await previous;
			} finally {
				signal.removeEventListener("abort", cancel);
			}
		}
		signal.throwIfAborted();
		if (this.#first) trace("audio.slot.promoted");
		return openFlac(this.file, this.#first ?? (await this.#head(signal)), signal, level);
	}
}

const managedQueue = Object.freeze({ ahead: 0.34, refill: 0.27 });

export class Playlist extends EventTarget {
	supports(mime: string) {
		return !!engine(mime);
	}
	readonly inline = typeof window !== "undefined" && !!managed();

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
	prerollThreshold(at: number) {
		if (!this.#speech) return managedQueue.ahead;
		return at < 0.1 ? 0.142 : 0.124;
	}
	#current?: MediaFile;
	#slots = new Map<MediaFile, Slot>();
	held = false;
	quarantine(held: boolean) {
		this.held = held;
		if (held) {
			this.playing(false);
			this.dispatchEvent(new Event("hold"));
		}
	}
	#playing = false;
	select(items?: Selection) {
		const files: (MediaFile | undefined)[] = items ? [items.current, items.next, items.previous] : [];
		if (items?.current !== this.#current) this.#playing = false;
		this.#current = items?.current;
		for (const [file, slot] of this.#slots)
			if (!files.includes(file)) {
				slot.live.abort();
				this.#slots.delete(file);
			}
		for (const file of files)
			if (file?.size && !file.blob && file.mime === "audio/flac" && !this.#slots.has(file))
				this.#slots.set(file, new Slot(file));
		this.playing(this.#playing);
	}
	playing(active: boolean) {
		this.#playing = active;
		for (const [file, slot] of this.#slots)
			if (file !== this.#current) {
				if (active && !this.held && file.available?.() !== false) slot.warm();
				else slot.park();
			}
	}
	open(
		file: MediaFile,
		signal: AbortSignal,
		audio: HTMLAudioElement,
		failed: () => void,
		stage: (name: StreamStage) => void,
		initial = 0,
	) {
		const type = engine(file.mime);
		if (!type) throw new UnsupportedStream();
		const slot = this.#slots.get(file) ?? new Slot(file);
		const life = AbortSignal.any([slot.live.signal, signal]);
		const source = new type();
		for (const event of ["startstreaming", "endstreaming"] as const)
			source.addEventListener(event, () => trace(`audio.mms.${event}`), { signal: life });
		const url = URL.createObjectURL(source);
		const local = type === managed() && !audio.hasAttribute("disableremoteplayback");
		if (local) audio.setAttribute("disableremoteplayback", "");
		life.addEventListener(
			"abort",
			() => {
				URL.revokeObjectURL(url);
				if (local) audio.removeAttribute("disableremoteplayback");
			},
			{ once: true },
		);
		source.addEventListener("sourceclose", failed, { once: true, signal: life });
		source.addEventListener(
			"sourceopen",
			() => {
				void pump(
					source,
					slot,
					audio,
					life,
					failed,
					stage,
					this.inline ? () => this.#level : undefined,
					this,
					initial,
				).catch(() => {
					if (!life.aborted) failed();
				});
			},
			{ once: true, signal: life },
		);
		return url;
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
function coverage(audio: HTMLAudioElement) {
	trace(
		audio.readyState >= 3
			? "audio.cover.future"
			: audio.readyState === 2
				? "audio.cover.current"
				: "audio.cover.no-data",
	);
	const at = audio.currentTime;
	const ranges = audio.buffered;
	for (let i = 0; i < ranges.length; i++) {
		if (ranges.start(i) > at) return trace("audio.cover.gap");
		if (ranges.end(i) > at) return trace("audio.cover.covered");
	}
	trace("audio.cover.empty");
}
const cues = new WeakMap<HTMLAudioElement, TextTrack>();
async function pump(
	source: MediaSource,
	slot: Slot,
	audio: HTMLAudioElement,
	life: AbortSignal,
	failed: () => void,
	stage: (name: StreamStage) => void,
	level: (() => number) | undefined,
	playlist: Playlist,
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
	const track = await slot.promote(life, level);
	life.throwIfAborted();
	stage("init");
	const buffer = source.addSourceBuffer(codec);
	source.duration = track.duration;
	await update(buffer, life, () => buffer.appendBuffer(track.config));
	buffer.appendWindowEnd = track.duration + 0.001;
	let task: AbortController | undefined;
	let dirty = false;
	let submitted = false;
	restore = Math.min(restore, Math.max(0, track.duration - 0.0001));
	let seeking = false;
	let discard = false;
	let priming = false;
	let cue: VTTCue | undefined;
	let filled = false;
	let preroll = false;
	let entered = false;
	const waiting = new WeakMap<AbortSignal, number>();
	const afterWait = () => {
		const scope = diagnosticScope();
		return scope && waiting.has(scope);
	};
	let published = -1;
	let consumed = 0;
	let crossed: VTTCue | undefined;
	const refill = () => {
		if (!cue || cue === crossed || cue.track !== cueTrack || audio.seeking || audio.paused || seeking || discard)
			return;
		trace("audio.wake.cue");
		if (afterWait()) trace("audio.after.cue");
		crossed = cue;
		consumed = cue.startTime;
		if (!entered) {
			entered = true;
			diag("audio.stream.cue");
		}
		wake();
		const second = Math.floor(audio.currentTime);
		if (!audio.seeking && !audio.paused && second !== published) {
			published = second;
			playlist.dispatchEvent(new Event("clock"));
		}
	};
	const cueTrack = level ? (cues.get(audio) ?? audio.addTextTrack("metadata")) : undefined;
	if (cueTrack) {
		cueTrack.mode = "hidden";
		cues.set(audio, cueTrack);
		cueTrack.addEventListener(
			"cuechange",
			() => {
				if (cue && cueTrack.activeCues?.[0] === cue) refill();
			},
			{ signal: life },
		);
		life.addEventListener(
			"abort",
			() => {
				if (cue?.track === cueTrack) cueTrack.removeCue(cue);
			},
			{ once: true },
		);
	}
	const run = async (signal: AbortSignal) => {
		while (!signal.aborted) {
			if (seeking || discard) {
				filled = entered = preroll = false;
				published = -1;
				consumed = 0;
				if (cueTrack && cue?.track === cueTrack) cueTrack.removeCue(cue);
				cue = undefined;
				priming = seeking;
				seeking = false;
				discard = false;
				if (level && buffer.buffered.length) {
					await update(buffer, life, () => buffer.remove(0, Infinity));
					continue;
				}
			}
			if (audio.paused && !priming && !audio.seeking) {
				trace("audio.pump.paused");
				return;
			}
			const now = Math.max(0, Math.min(track.duration - 0.0001, restore || Math.max(consumed, audio.currentTime)));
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
			const ahead = level ? policy.ahead : audio.paused ? 0.6 : 4;
			if (end - now >= ahead) {
				priming = false;
				if (filled) trace("audio.pump.full");
				if (afterWait()) trace("audio.after.full");
				if (!filled) {
					filled = true;
					diag("audio.stream.filled");
				}
				if (audio.paused) track.reset();
				if (cueTrack && !audio.paused) {
					if (cue && cue !== crossed && cue.startTime === end - policy.refill && cue.endTime === end) return;
					if (cue?.track === cueTrack) cueTrack.removeCue(cue);
					cue = new VTTCue(end - policy.refill, end, "");
					cue.addEventListener(
						"enter",
						(event) => {
							if (event.target === cue) refill();
						},
						{ once: true, signal: life },
					);
					cueTrack.addCue(cue);
				}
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
			if (restore && segment.start === 0 && !audio.muted) {
				audio.muted = true;
				if (!audio.muted) throw Error("Cannot silence start packet");
				const release = () => {
					if (!life.aborted && (restore || audio.seeking)) return;
					audio.removeEventListener("seeked", release);
					life.removeEventListener("abort", release);
					if (life.aborted) audio.pause();
					audio.muted = false;
				};
				life.addEventListener("abort", release, { once: true });
				audio.addEventListener("seeked", release, { signal: life });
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
				coverage(audio);
			}
			signal.throwIfAborted();
			if (restore > 0) {
				if (audio.paused || audio.seeking) return;
				if (covering(buffer.buffered, restore) <= restore) throw Error("Missing start position");
				consumed = restore;
				landing = true;
				restore = 0;
				audio.currentTime = consumed;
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
		if (life.aborted || playlist.held || slot.file.available?.() === false) return;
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
	audio.addEventListener("ratechange", wake, { signal: life });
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
