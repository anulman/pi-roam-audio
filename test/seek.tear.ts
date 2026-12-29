import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { offerOutput } from "../lease.ts";

const transport = host({
	open() {
		Object.assign(globalThis, {
			window: new EventTarget(),
			document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
		});
		const ended: Array<() => void> = [];
		let gain = 1,
			live = 0,
			ends = 0,
			losses = 0;
		const ctx = Object.assign(new EventTarget(), {
			currentTime: 0,
			state: "running",
			sampleRate: 48000,
			destination: {},
			async decodeAudioData() {
				return { duration: 8, numberOfChannels: 1, length: 384000 };
			},
			createGain: () => ({
				gain: {
					setTargetAtTime(value: number) {
						gain = value;
					},
				},
				connect() {},
				disconnect() {},
			}),
			createBufferSource() {
				return {
					onended: null,
					connect() {
						live++;
					},
					disconnect() {
						live--;
					},
					start() {
						ended.push(this.onended);
					},
					stop() {},
				};
			},
		});
		const lease = offerOutput(ctx, { closed() {} }, { decoding: false }, () => {});
		const ready = lease.output.decode(new ArrayBuffer(1), new AbortController().signal);
		let playing = false,
			revoked = false,
			seconds = 0,
			finished = 0,
			quiet = false,
			interrupted = 0;
		return {
			async step(op) {
				const track = await ready;
				if (op === "tick") {
					ctx.currentTime += 0.125;
					if (playing) seconds = Math.min(8, seconds + 0.125);
				}
				if (op === "pause") {
					track.pause();
					playing = false;
				}
				if (op === "play" || op === "rewind" || op === "forward" || op === "edge") {
					const offset =
						op === "play"
							? seconds
							: op === "rewind"
								? 0.0625
								: op === "edge"
									? 7.9375
									: Math.min(seconds + 1.25, 7.75);
					if (op !== "play") {
						track.pause();
						playing = false;
					}
					const ok = track.play(
						offset,
						() => ends++,
						() => losses++,
					);
					assert(ok === (!revoked && !playing && offset < 8), "accepted-only-live");
					if (ok) {
						seconds = offset;
						playing = true;
					}
				}
				if (op === "end" && playing) {
					const end = ended.at(-1);
					end();
					end();
					seconds = 8;
					playing = false;
					finished++;
				}
				if (op === "stale") for (const end of ended.slice(0, playing ? -1 : ended.length)) end();
				if (op === "duck") {
					track.quiet(!quiet);
					if (!revoked) quiet = !quiet;
				}
				if (op === "revoke") {
					lease.revoke();
					if (playing) interrupted++;
					playing = false;
					revoked = true;
				}
				assert(track.position() === seconds, "fractional-clock");
				assert(track.duration === 8, "stable-duration");
				assert(live === Number(playing), "one-node");
				assert(ends === finished && losses === interrupted, "one-terminal-event");
				assert(gain === (quiet ? 0.2 : 1), "persistent-gain");
			},
			count: () => live,
			close: () => lease.revoke(),
		};
	},
	act(s, op) {
		return s.step(op);
	},
	observe: (s) => s.count(),
	close: (s) => s.close(),
});
export default test({
	id: "seek",
	hosts: { transport },
	maxSteps: 40,
	concurrency: 2,
	choices: () =>
		["tick", "tick", "pause", "play", "rewind", "forward", "forward", "edge", "end", "stale", "duck", "revoke"].map(
			(v) => choice(v),
		),
	act(w, c) {
		w.hosts.transport.send(c);
	},
	check(w) {
		assert(w.snapshots.transport <= 1, "one-source");
	},
});
