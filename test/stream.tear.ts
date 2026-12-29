import { assert, choice, host, test } from "@anomaly/tear/mbt";
import type { SharedTrack } from "../contract.web.ts";
import { offerOutput } from "../lease.ts";

const model = host({
	open() {
		const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
		Object.assign(globalThis, { document: doc, window: new EventTarget() });
		const rate = 8000,
			frames = rate * 60 * 4 + 1;
		const pending: Array<{ first: number; signal: AbortSignal; resolve: (planes: Float32Array[]) => void }> = [];
		const nodes = new Map<object, () => void>();
		const stale: Array<() => void> = [];
		let gain = 1,
			plays = 0,
			errors = 0,
			ends = 0;
		const context = Object.assign(new EventTarget(), {
			currentTime: 0,
			sampleRate: rate,
			state: "running",
			destination: {},
			createBuffer(_channels: number, length: number) {
				return { length, getChannelData: () => new Float32Array(length) };
			},
			createGain() {
				return {
					gain: {
						setTargetAtTime(v: number) {
							gain = v;
						},
					},
					connect() {},
					disconnect() {},
				};
			},
			createBufferSource() {
				return {
					onended: undefined,
					connect() {},
					disconnect() {
						nodes.delete(this);
					},
					start(at: number) {
						const end = this.onended;
						plays++;
						nodes.set(this, () => {
							context.currentTime = at + this.buffer.length / rate;
							end();
						});
						stale.push(end);
					},
					stop() {},
				};
			},
		});
		const lease = offerOutput(context, { closed() {} }, { decoding: false }, () => {});
		const source = {
			sampleRate: rate,
			channels: 1,
			frames,
			read(first: number, _count: number, signal: AbortSignal) {
				return new Promise<Float32Array[]>((resolve) => pending.push({ first, signal, resolve }));
			},
		};
		let primed = true;
		let track: SharedTrack | undefined,
			active = false,
			revoked = false,
			submitted = 0,
			expectedErrors = 0,
			expectedEnds = 0,
			scheduled = 0,
			expectedGain = 1,
			queue = Promise.resolve();
		async function step(op) {
			if (op === "open" && !track && !revoked) {
				const promise = lease.output.stream?.(source, new AbortController().signal);
				assert(!!promise, "bounded-stream-api");
				pending.shift().resolve([new Float32Array(rate)]);
				track = await promise;
			}
			if (track && !revoked) {
				if (op === "play" || op === "tail") {
					const frame = op === "tail" ? frames - 1 : 0;
					const ok = track.play(
						frame / rate,
						() => ends++,
						() => errors++,
					);
					assert(ok === !active, "no-duplicate");
					if (ok) {
						active = true;
						submitted = frame;
						scheduled = frame === 0 && primed ? 1 : 0;
						primed = false;
						if (scheduled) submitted += rate;
					}
				}
				if (op === "gain") {
					expectedGain = expectedGain === 1 ? 0.2 : 1;
					track.quiet(expectedGain < 1);
				}
				if (op === "pause" || op === "revoke") {
					if (op === "pause") track.pause();
					else {
						lease.revoke();
						revoked = true;
						if (active) expectedErrors++;
					}
					active = false;
					scheduled = 0;
				}
				if (op === "end" && scheduled) {
					const play = nodes.values().next().value;
					play();
					scheduled--;
					if (!scheduled) {
						active = false;
						if (submitted === frames) expectedEnds++;
						else expectedErrors++;
					}
				}
			}
			if (op === "resolve" && pending.length) {
				const request = pending.shift();
				const count = Math.min(rate, frames - request.first);
				const live = !request.signal.aborted;
				const was = plays;
				request.resolve([new Float32Array(count)]);
				for (let i = 0; i < 5; i++) await Promise.resolve();
				if (live) {
					assert(active && request.first === submitted, "contiguous");
					submitted += count;
					scheduled++;
				} else assert(plays === was, "no-late-source");
			}
			if (op === "stale") for (const end of stale.slice(0, stale.length - nodes.size)) end();
			const reads = pending.filter((item) => !item.signal.aborted).length;
			assert(nodes.size + reads <= 6, "bounded-window");
			assert(reads <= 1, "one-read");
			assert(nodes.size === scheduled, "queue-depth");
			assert(gain === expectedGain, "gain");
			assert(ends === expectedEnds && errors === expectedErrors, "terminal-once");
		}
		return {
			run(op) {
				queue = queue.then(() => step(op));
				return queue;
			},
			snap: () => nodes.size,
			close: () => lease.revoke(),
		};
	},
	act(s, op) {
		return s.run(op);
	},
	observe: (s) => s.snap(),
	close: (s) => s.close(),
});
export default test({
	id: "stream",
	hosts: { model },
	maxSteps: 48,
	concurrency: 2,
	choices: () =>
		[
			"open",
			"open",
			"play",
			"play",
			"tail",
			"resolve",
			"resolve",
			"resolve",
			"resolve",
			"end",
			"gain",
			"stale",
			"pause",
			"revoke",
		].map((op) => choice(op)),
	act(w, op) {
		w.hosts.model.send(op);
	},
	check(w) {
		assert(w.snapshots.model <= 6, "bounded-sources");
	},
});
