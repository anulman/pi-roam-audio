import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { createPlaybackParticipants } from "../participants.ts";

const mixer = host({
	open() {
		const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
		const nav = {
			userActivation: { isActive: true },
			mediaSession: { playbackState: "none" },
			audioSession: Object.assign(new EventTarget(), { state: "active" }),
		};
		Object.assign(globalThis, { document: doc, window: new EventTarget() });
		Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
		let connections = 0,
			starts = 0,
			gains = 0;
		const ctx = Object.assign(new EventTarget(), {
			state: "running",
			sampleRate: 48000,
			currentTime: 0,
			createGain() {
				return {
					connect() {
						connections++;
					},
					disconnect() {
						connections--;
					},
					gain: {
						setValueAtTime() {
							gains++;
						},
					},
				};
			},
			createBuffer() {
				return { duration: 0.1, getChannelData: () => new Float32Array(4800) };
			},
			createBufferSource() {
				return {
					connect() {},
					disconnect() {},
					start() {
						starts++;
					},
					stop() {},
				};
			},
		});
		const clients = [0, 1].map(() => ({
			grant: new AbortController(),
			permission() {
				return this.grant.signal;
			},
			ready(o) {
				this.out = o;
			},
			closed() {
				this.closedCount++;
			},
			closedCount: 0,
		}));
		const pool = createPlaybackParticipants(() => clients);
		const h = pool.begin();
		h.attach(ctx);
		const source = (c) => c.out.source([new Float32Array(4800)], 48000);
		const tracks = clients.map(source);
		const active = [true, true],
			valid = [true, true],
			played = [false, false];
		let hidden = false;
		function kill(i) {
			valid[i] = active[i] = false;
		}
		return {
			step(op) {
				const i = op[0] === "a" ? 0 : 1,
					k = op.slice(1),
					c = clients[i],
					other = clients[1 - i];
				if (k === "cut") {
					tracks[i].cut();
					active[i] = false;
				}
				if (k === "abort") {
					c.grant.abort();
					kill(i);
				}
				if (k === "replace" && valid[i] && !hidden) {
					const old = tracks[i];
					old.cut();
					tracks[i] = source(c);
					played[i] = false;
					active[i] = true;
					assert(!old.gain(1), "stale");
				}
				if (k === "hide" || k === "show") {
					hidden = k === "hide";
					doc.visibilityState = hidden ? "hidden" : "visible";
					doc.dispatchEvent(new Event("visibilitychange"));
				}
				if (k === "call" || k === "stop" || k === "suspend") {
					if (k === "call") {
						nav.audioSession.state = "interrupted";
						nav.audioSession.dispatchEvent(new Event("statechange"));
					}
					if (k === "stop") h.cancel();
					if (k === "suspend") {
						ctx.state = "suspended";
						ctx.dispatchEvent(new Event("statechange"));
					}
					kill(0);
					kill(1);
				}
				const before = starts + gains;
				assert(!tracks[i].start(other.out.at(512)) && !tracks[i].gain(1, other.out.at(512) ?? {}), "foreign mark");
				assert(before === starts + gains, "no foreign mutation");
				if (k === "start") {
					const allowed = active[i] && !hidden && !played[i];
					assert(tracks[i].start(c.out.at(512)) === allowed, "once");
					if (allowed) played[i] = true;
				}
				if (k === "gain") assert(tracks[i].gain(0.25) === (active[i] && !hidden), "gain only on live source");
				assert(
					active.every((v, j) => v === tracks[j].active),
					"isolated",
				);
				assert(connections === active.filter(Boolean).length, "no orphan nodes");
				assert(
					valid.every((v, j) => clients[j].closedCount === Number(!v)),
					"notify once",
				);
			},
			close() {
				pool.dispose();
				assert(connections === 0, "released");
			},
		};
	},
	act(s, op) {
		s.step(op);
	},
	observe: () => null,
	close: (s) => s.close(),
});
export default test({
	id: "mixer",
	hosts: { mixer },
	maxSteps: 32,
	choices: () =>
		[
			"astart",
			"bstart",
			"again",
			"bgain",
			"acut",
			"bcut",
			"aabort",
			"babort",
			"areplace",
			"breplace",
			"ahide",
			"ashow",
			"acall",
			"astop",
			"asuspend",
		].map((x) => choice(x)),
	act(w, op) {
		w.hosts.mixer.send(op);
	},
	check() {},
});
