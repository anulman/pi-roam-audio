import { assert, choice, host, test } from "@anomaly/tear/mbt";
import type { SharedTrack, StartRequest } from "../contract.web.ts";
import { offerOutput } from "../lease.ts";

const model = host({
	open() {
		const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
		Object.assign(globalThis, { document: doc, window: new EventTarget() });
		const nodes = new Set<object>();
		let finish: () => void,
			graphs = 0,
			starts = 0;
		const ctx = Object.assign(new EventTarget(), {
			currentTime: 0,
			state: "running",
			sampleRate: 8000,
			destination: {},
			createGain() {
				graphs++;
				return { gain: { setTargetAtTime() {} }, connect() {}, disconnect() {} };
			},
			createBuffer(_c: number, length: number) {
				return { length, getChannelData: () => new Float32Array(length) };
			},
			createBufferSource() {
				return {
					onended: () => {},
					start() {
						starts++;
						const callback = this.onended;
						finish = () => {
							ctx.currentTime += 0.15;
							callback();
						};
					},
					connect() {
						nodes.add(this);
					},
					disconnect() {
						nodes.delete(this);
					},
					stop() {},
				};
			},
		});
		const lease = offerOutput(ctx, { closed() {} }, { decoding: false }, () => {});
		const output = lease.output;
		const source = {
			frames: 1000,
			channels: 1,
			sampleRate: 8000,
			async read() {
				return [new Float32Array(1000)];
			},
		};
		let track: SharedTrack,
			candidate: SharedTrack | undefined,
			token: StartRequest | undefined,
			command: AbortController;
		let status = "playing",
			phase = "none",
			previous: () => void,
			accepted = 1,
			advance = false,
			ends = 0,
			expectedEnds = 0,
			terminalGranted = false;
		function issue(mode: boolean | "resume", allowed?: boolean) {
			const ctl = new AbortController();
			const request = output.requestSwitch?.(track, ctl.signal, mode);
			if (allowed === undefined) terminalGranted = !!request;
			else
				assert(
					!!request === allowed,
					mode === true ? "terminal-only" : mode === "resume" ? "remote-only" : "active-only",
				);
			if (request) {
				command = ctl;
				token = request;
				phase = "issued";
				candidate = undefined;
			}
		}
		function end() {
			ends++;
			if (advance) issue(true);
		}
		const init = output.stream(source, new AbortController().signal).then((t) => {
			track = t;
			t.play(0, end, () => {});
			doc.visibilityState = "hidden";
			doc.dispatchEvent(new Event("visibilitychange"));
		});
		async function step(op) {
			if (op === "skip") issue(false, phase === "none" && status === "playing");
			if (op === "resume") issue("resume", phase === "none" && status === "remote");
			if (op === "fake") issue(true, false);
			if (op === "load" && phase === "issued") {
				candidate = await output.stream(source, command.signal, token);
				phase = "ready";
			}
			if (op === "commit" && candidate) {
				const old = finish;
				const ok = candidate.play(0, end, () => {}, undefined, token);
				assert(ok === (phase === "ready"), "only-current-owner");
				if (ok) {
					previous = old;
					track = candidate;
					accepted++;
					phase = "none";
					status = "playing";
				}
			}
			if (op === "cancel" && phase !== "none") {
				command.abort();
				phase = "none";
			}
			if (op === "stop" || op === "pause") {
				const remote = op === "pause";
				previous = finish;
				track.pause(remote);
				phase = "none";
				status = status === "playing" && remote ? "remote" : "stopped";
			}
			if (op === "revoke") {
				lease.revoke();
				phase = "none";
				status = "revoked";
			}
			if (op === "hide") {
				doc.dispatchEvent(new Event("visibilitychange"));
				phase = "none";
			}
			if ((op === "end" || op === "advance") && status === "playing") {
				advance = op === "advance";
				status = "ended";
				const before = phase;
				previous = finish;
				expectedEnds++;
				terminalGranted = false;
				finish();
				assert(terminalGranted === (advance && before === "none"), "terminal-once");
				if (before !== "none") phase = "none";
			}
			if (op === "stale") previous?.();
			assert(ends === expectedEnds, "no-stale-end");
			assert(graphs === 1, "no-new-graph");
			assert(starts === accepted, "no-auto-start");
			assert(nodes.size === Number(status === "playing"), "keep-old-until-success");
		}
		let serial = init;
		return {
			run(op) {
				serial = serial.then(() => step(op));
				return serial;
			},
			close: () => lease.revoke(),
			count: () => nodes.size,
		};
	},
	act(s, op) {
		return s.run(op);
	},
	observe: (s) => s.count(),
	close: (s) => s.close(),
});
export default test({
	id: "transport",
	hosts: { model },
	maxSteps: 25,
	concurrency: 2,
	choices: () =>
		[
			"skip",
			"skip",
			"resume",
			"pause",
			"fake",
			"load",
			"load",
			"commit",
			"commit",
			"advance",
			"advance",
			"end",
			"cancel",
			"stop",
			"stale",
			"hide",
			"revoke",
		].map((op) => choice(op)),
	act(w, op) {
		w.hosts.model.send(op);
	},
	check(w) {
		assert(w.snapshots.model <= 1, "one-active");
	},
});
