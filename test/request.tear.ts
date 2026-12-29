import { assert, choice, host, test } from "@anomaly/tear/mbt";
import type { SharedTrack, StartRequest } from "../contract.web.ts";
import { offerOutput } from "../lease.ts";

const commands = host({
	open() {
		const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
		const mediaSession = { playbackState: "none" };
		Object.assign(globalThis, { window: new EventTarget(), document: doc });
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaSession } });
		let live = 0;
		const context = Object.assign(new EventTarget(), {
			state: "running",
			sampleRate: 48000,
			currentTime: 0,
			destination: {},
			async decodeAudioData() {
				return { duration: 1, numberOfChannels: 1, length: 48000 };
			},
			createGain() {
				return { gain: {}, connect() {}, disconnect() {} };
			},
			createBufferSource() {
				return {
					connect() {
						live++;
					},
					disconnect() {
						live--;
					},
					start() {},
					stop() {},
				};
			},
		});
		const lease = offerOutput(context, { closed() {} }, { decoding: false }, () => {});
		const output = lease.output;
		const prepared = output.usePrepared;
		let pending = Promise.resolve();
		let signal = new AbortController(),
			token: StartRequest | undefined,
			track: SharedTrack | undefined;
		let stage = "idle";
		let playing = false;
		function reset() {
			signal.abort();
			signal = new AbortController();
			track?.dispose();
			track = undefined;
			token = undefined;
			stage = "idle";
			playing = false;
		}
		function interrupt() {
			if (!playing) stage = "idle";
		}
		return {
			close() {
				lease.revoke();
			},
			count() {
				return live;
			},
			step(op) {
				pending = pending.then(() => this.perform(op));
				return pending;
			},
			async perform(op) {
				if (op === "hide" || op === "show") {
					doc.visibilityState = op === "hide" ? "hidden" : "visible";
					doc.dispatchEvent(new Event("visibilitychange"));
					interrupt();
				}
				if (op === "pause") reset();
				if (op === "interrupt") {
					context.state = "suspended";
					context.dispatchEvent(new Event("statechange"));
					context.state = "running";
					context.dispatchEvent(new Event("statechange"));
					interrupt();
				}
				if (op === "request" && doc.visibilityState === "hidden") {
					reset();
					token = output.requestStart?.(signal.signal);
					stage = "issued";
				}
				if (op === "prepared" && token) {
					const ok = prepared(signal.signal, token);
					assert(ok === (stage === "issued"), "one-prepared-start");
					if (ok) stage = "prepared";
				}
				if (op === "finish" && token) {
					const ok = token.finish();
					assert(ok === (stage === "prepared"), "no-late-completion");
					if (ok) stage = "idle";
				}
				if (op === "play" && stage === "issued") {
					const decoded = await output.decode(new ArrayBuffer(1), signal.signal, token).catch(() => undefined);
					assert(!!decoded, "fresh-hidden-request-decodes");
					track = decoded;
					stage = "decoded";
				}
				if (op === "start" && track) {
					const ok = track.play(
						0,
						() => {},
						() => {
							playing = false;
						},
						undefined,
						token,
					);
					assert(ok === (stage === "decoded"), "current-one-use-start");
					if (ok) {
						playing = true;
						stage = "idle";
					}
				}
				if (op === "plain" && doc.visibilityState === "hidden") {
					const denied = await output.decode(new ArrayBuffer(1), signal.signal).then(
						() => false,
						() => true,
					);
					assert(denied && !output.available, "hidden-stays-locked");
				}
				assert(live === Number(playing), "one-live-source");
			},
		};
	},
	act(s, op) {
		return s.step(op);
	},
	observe: (s) => s.count(),
	close: (s) => s.close(),
});
export default test({
	id: "command",
	hosts: { commands },
	maxSteps: 32,
	concurrency: 2,
	choices: () =>
		["hide", "request", "request", "play", "start", "prepared", "finish", "pause", "show", "interrupt", "plain"].map(
			(op) => choice(op),
		),
	act(w, op) {
		w.hosts.commands.send(op);
	},
	check(w) {
		assert(w.snapshots.commands <= 1, "isolated");
	},
});
