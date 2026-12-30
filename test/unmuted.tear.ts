import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { muted } from "./interruption-fixture.mjs";

const events = ["silence", "return-track", "release", "owner-stop", "mute", "ended", "deny", "interrupt"] as const;
const model = host({
	async open() {
		const f = await muted("playing", false, false);
		f.interrupt();
		let done = false;
		return {
			step(e: (typeof events)[number]) {
				if (done) return;
				switch (e) {
					case "silence":
						if (f.session.state !== "interrupted") return;
						f.tap.muted = true;
						f.tap.dispatchEvent(new Event("mute"));
						break;
					case "return-track":
						f.tap.muted = false;
						f.tap.dispatchEvent(new Event("unmute"));
						break;
					case "release":
						f.release();
						break;
					case "interrupt":
						f.interrupt();
						break;
					case "owner-stop":
						f.voice.abort();
						done = true;
						break;
					case "deny":
						f.duplex.dispatch({ type: "disconnect", forbidden: true });
						done = true;
						break;
					case "ended":
						f.tap.stop();
						f.tap.dispatchEvent(new Event("ended"));
						done = true;
						break;
					case "mute":
						f.duplex.dispatch({ type: "mute", muted: true });
						f.release();
						f.native();
						f.stale({});
						assert(f.duplex.muted && !f.duplex.inputRequested, "mute wins over native focus");
						assert(!f.el.paused && !f.events.includes("input"), "music without input");
						done = true;
						return;
				}
				assert(f.session.type === (done ? "auto" : "play-and-record"), "owned policy lost or survived revocation");
				if (f.tap.muted || f.session.state === "interrupted") f.stale({});
				assert(
					!f.events.includes("input") && f.events.filter((x: string) => x === "capture").length === 1,
					"input denied while interrupted",
				);
			},
			close: f.close,
		};
	},
	act(s, e) {
		s.step(e);
	},
	observe: () => ({}),
	close: (s) => s.close(),
});
export default test({
	id: "unmuted-interruption",
	hosts: { model },
	maxSteps: 14,
	concurrency: 2,
	choices: () => events.map((e) => choice(e)),
	act(w, e) {
		w.hosts.model.send(e);
	},
});
