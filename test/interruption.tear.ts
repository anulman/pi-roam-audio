import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { muted } from "./interruption-fixture.mjs";

const events = [
	"restore",
	"manual",
	"stop",
	"revoke",
	"blocked",
	"track-lost",
	"takeover",
	"pause",
	"idle",
	"soft",
	"active-before-clock",
] as const;
const model = host({
	async open() {
		const f = await muted();
		let authorized = true;
		f.interrupt();
		return {
			step(event: (typeof events)[number]) {
				switch (event) {
					case "restore":
						f.release();
						if (f.el.src) f.native();
						break;
					case "manual":
						f.client.dispatch({ type: "pause" });
						authorized = false;
						break;
					case "pause":
						f.action("pause");
						authorized = false;
						break;
					case "blocked":
						f.duplex.dispatch({ type: "disconnect", forbidden: true });
						authorized = false;
						break;
					case "stop":
						f.client.dispatch({ type: "stop" });
						authorized = false;
						break;
					case "revoke":
						f.grant.abort();
						authorized = false;
						break;
					case "track-lost":
						f.tap.stop();
						f.tap.dispatchEvent(new Event("ended"));
						authorized = false;
						break;
					case "takeover":
						f.media.metadata = {};
						authorized = false;
						break;
					case "idle":
						f.visibility("hidden");
						break;
					case "active-before-clock":
						f.transition("suspended");
						f.transition("active", f.session);
						assert(f.el.paused, "active alone cannot start playback");
						f.transition("running");
						if (f.el.src) f.native();
						assert(f.el.paused !== authorized, "native return follows clock recovery");
						if (authorized) f.interrupt();
						break;
					case "soft":
						f.transition("active", f.session);
						f.transition("suspended");
						authorized = false;
						break;
				}
				if (event === "restore") {
					assert(f.el.paused !== authorized, "only uninterrupted owner follows native return");
					if (authorized) f.interrupt();
				}
				assert(f.log.filter((x: string) => x === "play").length === 1, "no script play");
				f.stale({});
				assert(f.duplex.muted && !f.duplex.inputRequested && f.processors.length === 2, "no capture restart");
				assert(
					!f.events.includes("input") && f.events.filter((x: string) => x === "capture").length === 1,
					"no second grant or sample",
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
	id: "muted-interruption",
	hosts: { model },
	maxSteps: 16,
	concurrency: 2,
	choices: () => events.map((e) => choice(e)),
	act(w, e) {
		w.hosts.model.send(e);
	},
});
