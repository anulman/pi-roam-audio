import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { followOutput } from "../hold.ts";

const route = host({
	open() {
		const session = Object.assign(new EventTarget(), { type: "playback", state: "active" });
		const mediaSession = { playbackState: "none" };
		Object.defineProperty(globalThis, "navigator", {
			configurable: true,
			value: { audioSession: session, mediaSession },
		});
		Object.assign(globalThis, { document: { visibilityState: "hidden" } });
		const ctx = { state: "running", currentTime: 0 };
		let owner = new AbortController(),
			expected = true,
			held = false,
			lost = false;
		const watch = followOutput(
			ctx,
			(v) => {
				held = v;
			},
			() => {
				assert(!lost, "single loss");
				lost = true;
				held = false;
			},
			() => owner.signal,
		);
		let consumed = false;
		function reset() {
			consumed = false;
			watch.clear();
			owner = new AbortController();
			session.type = "playback";
			session.state = "active";
			mediaSession.playbackState = "none";
			ctx.state = "running";
			expected = true;
			lost = held = false;
			watch.visibility();
		}
		reset();
		return {
			step(op) {
				if (lost || op === "reset") reset();
				if (op === "pause") mediaSession.playbackState = "paused";
				if (op === "call") session.state = "interrupted";
				if (op === "foreign") session.type = "auto";
				if (op === "replace") {
					owner = new AbortController();
					if (held) expected = false;
				}
				if (op === "drop") {
					owner.abort();
					assert(!held, "synchronous release");
				}
				if (op === "interrupt") {
					ctx.state = "interrupted";
					if (consumed) expected = false;
				}
				if (held && op === "running") consumed = true;
				if (op === "running") ctx.state = "running";
				if (op === "drift") {
					ctx.currentTime += 1;
					if (held) expected = false;
				}
				if (held || ctx.state === "interrupted")
					expected &&=
						mediaSession.playbackState !== "paused" &&
						session.state === "active" &&
						session.type === "playback" &&
						!owner.signal.aborted;
				if (!lost) watch.check();
				assert(lost !== expected, "only eligible muted playback survives");
				assert(held === (!lost && ctx.state === "interrupted"), "hold only current interrupted source");
			},
			close: () => watch.clear(),
		};
	},
	act(s, op) {
		s.step(op);
	},
	observe: () => null,
	close: (s) => s.close(),
});
export default test({
	id: "muted",
	hosts: { route },
	maxSteps: 25,
	choices: () =>
		[
			"interrupt",
			"interrupt",
			"interrupt",
			"running",
			"drift",
			"foreign",
			"replace",
			"pause",
			"call",
			"drop",
			"reset",
		].map((x) => choice(x)),
	act(w, op) {
		w.hosts.route.send(op);
	},
	check() {},
});
