import type { Decode, Samples } from "./mse-compressed.ts";
import type { Input, Output, Tick } from "./mse-link.ts";
import { codec, Demand, pump } from "./mse-pump.ts";
import type { Chunk } from "./mse-read.ts";
import { openRange, waveMime } from "./mse-wave.ts";
import { estimate, refillDelay, supportedRate } from "./rate.ts";

const port = globalThis as unknown as Pick<Worker, "onmessage" | "postMessage">;
const send = (message: Output) =>
	port.postMessage(
		message,
		message.type === "ready" ? [message.handle] : message.type === "decode" ? [message.data.buffer] : [],
	);
const playlist = new Demand();
const life = new AbortController();
let source: MediaSource;
const opened = Promise.withResolvers<void>();
const head = Promise.withResolvers<Extract<Input, { type: "head" }>>();
const silence = Promise.withResolvers<void>();
let pending: { id: number; finish: (data?: Chunk | Samples) => void } | undefined,
	id = 0;
function fail() {
	if (!life.signal.aborted) {
		life.abort();
		send({ type: "error" });
	}
}
function prepare(managed: boolean) {
	const scope = globalThis as typeof globalThis & { ManagedMediaSource?: typeof MediaSource };
	const type = managed ? scope.ManagedMediaSource : scope.MediaSource;
	if (!type?.isTypeSupported(codec)) return fail();
	source = new type();
	const { handle } = source as MediaSource & { handle: MediaSourceHandle };
	if (!handle) return fail();
	source.addEventListener("sourceopen", () => opened.resolve(), { once: true });
	source.addEventListener(
		"sourceclose",
		() => {
			life.abort();
			send({ type: "closed" });
		},
		{ once: true },
	);
	send({ type: "ready", handle, pcmWave: true, compressed: true });
}
class Clock extends EventTarget {
	at = 0;
	paused = true;
	ended = false;
	seeking = false;
	readyState = 0;
	playbackRate = 1;
	epoch = 0;
	#end = 0;
	#running = false;
	#stamp = 0;
	#timer?: ReturnType<typeof setTimeout>;
	get currentTime() {
		if (!this.#running) return this.at;
		return estimate(this.at, this.#end, (performance.now() - this.#stamp) / 1000, this.playbackRate);
	}
	set currentTime(at: number) {
		this.#running = false;
		this.at = at;
		send({ type: "land", at, epoch: this.epoch });
	}
	cue(end?: number, refresh = false) {
		clearTimeout(this.#timer);
		if (refresh || this.#end !== end) send({ type: "cue", end, epoch: this.epoch });
		this.#end = end ?? 0;
		if (!this.#running || !end) return;
		const ms = refillDelay(
			this.at,
			this.currentTime,
			end - playlist.lead(this.playbackRate, "refill"),
			this.playbackRate,
		);
		if (ms === undefined) return;
		this.#timer = setTimeout(() => {
			if (this.#running) this.dispatchEvent(new Event("cue"));
		}, ms);
	}
	update(t: Tick) {
		const advanced = t.at > this.at;
		if (t.epoch !== this.epoch) {
			this.#end = 0;
			this.epoch = t.epoch;
		}
		this.paused = t.paused;
		this.at = t.at;
		this.ended = t.ended;
		this.seeking = t.seeking;
		this.readyState = t.ready;
		this.playbackRate = t.rate;
		if (
			t.paused ||
			t.ended ||
			t.seeking ||
			!supportedRate(t.rate) ||
			t.held ||
			t.type === "waiting" ||
			t.type === "pause" ||
			t.type === "seeking"
		) {
			this.#running = false;
			clearTimeout(this.#timer);
		} else if (advanced || t.type === "playing" || t.type === "cue") this.#running = true;
		this.#stamp = performance.now();
		if (t.type === "ratechange" && this.#running && this.#end) this.cue(this.#end, true);
		const suspended = t.held && !playlist.held;
		playlist.held = t.held;
		if (suspended) playlist.dispatchEvent(new Event("hold"));
		playlist.level(t.gain);
		playlist.voice(t.speech);
		if (t.type === "hold" || t.type === "level" || t.type === "voice") return;
		if (t.type === "seek" || t.type === "resume") playlist.dispatchEvent(new Event(t.type));
		else this.dispatchEvent(new Event(t.type));
	}
}
const clock = new Clock();
function request<T extends Chunk | Samples>(signal: AbortSignal, post: (id: number) => void) {
	return new Promise<T>((resolve, reject) => {
		signal.throwIfAborted();
		const token = ++id;
		const abort = () => {
			if (pending?.id === token) {
				pending = undefined;
				send({ type: "cancel" });
				reject(signal.reason);
			}
		};
		pending = {
			id: token,
			finish(data) {
				signal.removeEventListener("abort", abort);
				if (data) resolve(data as T);
				else reject(Error("Stream input unavailable"));
			},
		};
		signal.addEventListener("abort", abort, { once: true });
		post(token);
	});
}
const decode: Decode = (input, signal) =>
	request<Samples>(signal, (id) => send({ ...input, type: "decode", epoch: clock.epoch, id }));
async function start({ initial, inline, tick }: Extract<Input, { type: "start" }>) {
	clock.update(tick);
	send({ type: "started" });
	await opened.promise;
	const level = inline ? () => playlist.gain : undefined;
	await pump(
		source,
		{
			audio: clock,
			available: () => clock.playbackRate !== 0,
			async promote() {
				const { data, size, pcmWave, compressed, rolling } = await head.promise;
				return openRange(
					{
						size,
						advance: rolling ? (plan) => send({ type: "advance", plan, epoch: clock.epoch }) : undefined,
						mime: compressed ?? (pcmWave ? waveMime : "audio/flac"),
						read(offset, length, signal, purpose = "current") {
							return request<Chunk>(signal, (id) =>
								send({ type: "read", id, epoch: clock.epoch, offset, length, purpose }),
							);
						},
					},
					data,
					life.signal,
					level,
					decode,
				);
			},
			silence() {
				send({ type: "silence" });
				return silence.promise;
			},
			cue: (end) => clock.cue(end),
		},
		life.signal,
		fail,
		(stage) => send({ type: "stage", stage }),
		level,
		playlist,
		initial,
	);
}
port.onmessage = ({ data }: MessageEvent<Input>) => {
	switch (data.type) {
		case "prepare":
			prepare(data.managed);
			break;
		case "start":
			void start(data).catch(fail);
			break;
		case "head":
			head.resolve(data);
			break;
		case "silenced":
			silence.resolve();
			break;
		case "tick":
			clock.update(data.tick);
			break;
		case "samples":
		case "page":
			if (pending?.id === data.id) {
				pending.finish(data.type === "page" ? data.data : data.samples);
				pending = undefined;
			}
			break;
	}
};
