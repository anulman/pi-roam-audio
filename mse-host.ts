import { beginRefill, captureDiagnostics, refill } from "./diagnostics.ts";
import type { MediaFile } from "./driver-contract.ts";
import { compressed, decoder } from "./mse-compressed.ts";
import type { Input, Output, Tick } from "./mse-link.ts";
import type { Demand, StreamStage } from "./mse-pump.ts";
import { type Chunk, page, type RangeInput } from "./mse-read.ts";
import { waveMime } from "./mse-wave.ts";
import { rolling } from "./mse-window.ts";
import { audio as plugin } from "./plugin.ts";

type Slot = { file: MediaFile; header(signal: AbortSignal): Promise<Chunk> };

export function silenceStart(audio: HTMLAudioElement, life: AbortSignal, restoring: () => boolean) {
	if (audio.muted) return;
	audio.muted = true;
	if (!audio.muted) throw Error("Cannot silence start packet");
	const release = () => {
		if (!life.aborted && (restoring() || audio.seeking)) return;
		audio.removeEventListener("seeked", release);
		life.removeEventListener("abort", release);
		if (life.aborted) audio.pause();
		audio.muted = false;
	};
	life.addEventListener("abort", release, { once: true });
	audio.addEventListener("seeked", release, { signal: life });
}
const cues = new WeakMap<HTMLAudioElement, TextTrack>();
export function nativeCue(
	audio: HTMLAudioElement,
	playlist: Demand,
	life: AbortSignal,
	wake: (at: number) => void = () => audio.dispatchEvent(new Event("cue")),
) {
	const track = cues.get(audio) ?? audio.addTextTrack("metadata");
	track.mode = "hidden";
	cues.set(audio, track);
	let cue: VTTCue | undefined;
	let published = -1;
	const remove = () => {
		if (cue?.track === track) track.removeCue(cue);
		cue = undefined;
	};
	const enter = () => {
		if (!cue || cue.track !== track || audio.seeking || audio.paused) return;
		const start = cue.startTime;
		remove();
		wake(start);
		const second = Math.floor(audio.currentTime);
		if (second !== published) {
			published = second;
			playlist.dispatchEvent(new Event("clock"));
		}
	};
	track.addEventListener(
		"cuechange",
		() => {
			if (cue && track.activeCues?.[0] === cue) enter();
		},
		{ signal: life },
	);
	life.addEventListener("abort", remove, { once: true });
	return (end?: number) => {
		if (end === undefined) published = -1;
		const start = end === undefined ? 0 : Math.max(0, end - playlist.lead(audio.playbackRate, "refill"));
		if (end === cue?.endTime && start === cue?.startTime) return;
		remove();
		if (end === undefined || audio.paused) return;
		cue = new VTTCue(start, end, "");
		cue.addEventListener(
			"enter",
			(e) => {
				if (e.target === cue) enter();
			},
			{ once: true },
		);
		track.addCue(cue);
	};
}

export class WorkerStandby {
	#worker?: Worker;
	#handle?: MediaSourceHandle;
	#unsupported = false;
	#wave = false;
	#compressed = false;
	clear() {
		this.#worker?.terminate();
		this.#worker = undefined;
		this.#handle = undefined;
	}
	prepare(type: typeof MediaSource, managed: boolean) {
		if (
			this.#worker ||
			this.#unsupported ||
			typeof Worker === "undefined" ||
			type.canConstructInDedicatedWorker === false
		)
			return;
		const fail = () => {
			this.clear();
			this.#unsupported = true;
		};
		try {
			const worker = new Worker(plugin.route("stream/mse-v1.js"));
			this.#worker = worker;
			worker.onmessage = ({ data }: MessageEvent<Output>) => {
				if (this.#worker !== worker) return;
				if (data.type !== "ready") return fail();
				this.#wave = data.pcmWave === true;
				this.#compressed = data.compressed === true;
				this.#handle = data.handle;
			};
			worker.onerror = worker.onmessageerror = () => {
				if (this.#worker === worker) fail();
			};
			worker.postMessage({ type: "prepare", managed } satisfies Input);
		} catch {
			fail();
		}
	}
	take(mime: string) {
		if ((mime === waveMime && !this.#wave) || (compressed(mime) && !this.#compressed)) return;
		const worker = this.#worker,
			handle = this.#handle;
		if (!worker || !handle) return;
		this.#worker = undefined;
		this.#handle = undefined;
		return new StreamWorker(worker, handle);
	}
}

class StreamWorker {
	readonly worker: Worker;
	readonly handle: MediaSourceHandle;
	constructor(worker: Worker, handle: MediaSourceHandle) {
		this.worker = worker;
		this.handle = handle;
	}
	attach(
		slot: Slot,
		audio: HTMLAudioElement,
		life: AbortSignal,
		failed: () => void,
		stage: (name: StreamStage) => void,
		playlist: Demand,
		initial: number,
		inline: boolean,
	) {
		const { worker, handle } = this;
		const report = captureDiagnostics();
		const player = audio as { srcObject: MediaSourceHandle | null };
		try {
			player.srcObject = handle;
			if (player.srcObject !== handle) {
				player.srcObject = null;
				throw Error();
			}
		} catch {
			worker.terminate();
			return;
		}
		const send = (message: Input) => {
			if (life.aborted) return;
			const bytes = message.type === "head" || message.type === "page" ? message.data : undefined;
			worker.postMessage(
				message,
				bytes
					? [bytes.buffer]
					: message.type === "samples" && message.samples
						? message.samples.map((channel) => channel.buffer)
						: [],
			);
		};
		let epoch = 0;
		let restoring = initial > 0;
		let landing = false;
		let read: AbortController | undefined;
		const available = () => !life.aborted && !playlist.held && slot.file.available?.() !== false;
		const tick = (type: Tick["type"], at = 0): Tick => ({
			type,
			at: Math.max(at, audio.currentTime),
			paused: audio.paused,
			seeking: audio.seeking,
			ended: audio.ended,
			ready: audio.readyState,
			rate: audio.playbackRate,
			gain: playlist.gain,
			speech: playlist.speech,
			held: !available() || audio.playbackRate === 0,
			epoch,
		});
		const update = (type: Tick["type"], at?: number) => {
			if (type === "seeked" || type === "seek") landing = false;
			if (type === "hold" || type === "pause" || (type === "seeking" && !landing)) {
				epoch++;
				read?.abort();
			}
			if (type === "seeking" || type === "seek") restoring = false;
			if (type === "seeking") landing = false;
			send({ type: "tick", tick: tick(type, at) });
		};
		const cue = inline ? nativeCue(audio, playlist, life, (at) => update("cue", at)) : () => {};
		for (const event of [
			"play",
			"pause",
			"playing",
			"waiting",
			"timeupdate",
			"seeking",
			"seeked",
			"ratechange",
		] as const)
			audio.addEventListener(event, () => update(event), { signal: life });
		for (const event of ["level", "voice", "hold", "resume", "seek"] as const)
			playlist.addEventListener(event, () => update(event), { signal: life });
		life.addEventListener(
			"abort",
			() => {
				const ended = player.srcObject === handle && audio.ended;
				if (player.srcObject === handle) player.srcObject = null;
				if (!ended) return worker.terminate();
				const finish = () => {
					clearTimeout(deadline);
					worker.terminate();
				};
				const deadline = setTimeout(finish, 500);
				worker.onerror = worker.onmessageerror = finish;
				worker.onmessage = ({ data }: MessageEvent<Output>) => {
					if (data.type === "closed" || data.type === "error") finish();
				};
			},
			{ once: true },
		);
		const fail = () => {
			if (!life.aborted) failed();
		};
		let file: RangeInput = slot.file;
		const decode = decoder();
		const supply = async (request: Extract<Output, { type: "decode" | "read" }>) => {
			const { id, epoch: stamp } = request;
			if (stamp !== epoch) return;
			if (!available() || audio.playbackRate === 0) return update("hold");
			if (read && !read.signal.aborted) return fail();

			if (request.type === "decode") {
				if (!compressed(file.mime)) return fail();
			} else {
				const { offset, length, purpose } = request;
				if (audio.paused && !audio.seeking && purpose === "prefetch") return update("pause");
				if (
					!Number.isSafeInteger(offset) ||
					offset < 0 ||
					length <= 0 ||
					length !== Math.min(page, file.size - offset)
				)
					return fail();
			}
			const op = new AbortController();
			read = op;
			const signal = AbortSignal.any([op.signal, life]);
			const active = () => !signal.aborted && available() && audio.playbackRate !== 0;
			const purpose = request.type === "read" ? request.purpose : undefined;
			const finish = purpose && beginRefill(`audio.pending.${purpose}`, signal);
			try {
				if (request.type === "decode") {
					const samples = await decode(request, signal);
					if (active()) return send({ type: "samples", id, samples });
				} else {
					const { offset, length, purpose } = request;
					refill(`audio.read.${purpose}`);
					const result = await file.read(offset, length, signal, purpose);
					if (active() && result.length === length) {
						finish?.(`audio.read.${purpose}-ok`, "audio.more.read");
						return send({ type: "page", id, data: new Uint8Array(result) });
					}
				}
			} catch {
			} finally {
				if (read === op) read = undefined;
			}
			if (purpose) finish?.(`audio.read.${purpose}-${signal.aborted ? "abort" : "failed"}`);
			if (!signal.aborted) {
				if (!active()) update("hold");
				else send(request.type === "read" ? { type: "page", id } : { type: "samples", id });
			}
		};
		worker.onerror = worker.onmessageerror = fail;
		worker.onmessage = ({ data }: MessageEvent<Output>) => {
			if (life.aborted) return;
			try {
				switch (data.type) {
					case "advance":
						if (data.epoch === epoch && available()) file.advance?.(data.plan);
						break;
					case "started":
						report("audio.stream.worker-ack");
						break;
					case "stage":
						stage(data.stage);
						break;
					case "closed":
					case "error":
						fail();
						break;
					case "decode":
					case "read":
						void supply(data).catch(fail);
						break;
					case "cancel":
						read?.abort();
						break;
					case "silence":
						if (restoring) silenceStart(audio, life, () => restoring);
						send({ type: "silenced" });
						break;
					case "cue":
						if (data.epoch === epoch) cue(data.end);
						break;
					case "land":
						if (restoring && available() && !audio.paused && epoch === data.epoch) {
							restoring = false;
							landing = true;
							audio.currentTime = data.at;
						}
						break;
				}
			} catch {
				fail();
			}
		};
		send({ type: "start", tick: tick("play"), initial, inline });
		report("audio.stream.worker-start");
		void slot
			.header(life)
			.then((data) => {
				if (available()) {
					file = rolling(slot.file, data, life, audio, playlist);
					send({
						...(file.advance ? { rolling: true as const } : {}),
						type: "head",
						...(compressed(slot.file.mime) ? { compressed: slot.file.mime } : {}),
						...(slot.file.mime === waveMime ? { pcmWave: true as const } : {}),
						data: new Uint8Array(data),
						size: slot.file.size,
					});
					report("audio.stream.worker-head");
				} else fail();
			})
			.catch(fail);
		return handle;
	}
}
