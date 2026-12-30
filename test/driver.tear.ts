import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { playing, setup } from "./driver-fixture.mjs";

const events = [
	"play",
	"suspend",
	"run",
	"pause",
	"revoke",
	"off",
	"changeVisibility",
	"stop",
	"play",
	"suspend",
	"run",
	"run",
	"vol",
	"seek",
] as const;
const model = host({
	async open() {
		const f = setup();
		await playing(f);
		let active = true,
			playingNow = true,
			pending = false,
			suspended = false,
			visible = false;
		return {
			async step(op: (typeof events)[number]) {
				switch (op) {
					case "play":
						f.action("play");
						if (active) {
							if (suspended) pending = true;
							else playingNow = true;
						}
						break;
					case "pause":
						f.action("pause");
						playingNow = pending = false;
						break;
					case "suspend":
						f.transition("suspended");
						suspended = true;
						playingNow = pending = false;
						break;
					case "run":
						f.transition("running");
						suspended = false;
						if (active && pending) playingNow = true;
						pending = false;
						break;
					case "changeVisibility":
						visible = !visible;
						f.visibility(visible ? "visible" : "hidden");
						pending = false;
						break;
					case "seek":
						pending = false;
						f.action("seekto", { seekTime: 91 });
						break;
					case "vol":
						if (active) f.client.dispatch({ ...f.settings, quiet: true });
						break;
					case "stop":
					case "off":
					case "revoke":
						if (op === "stop") f.action("stop");
						else if (op === "off") f.client.dispatch({ ...f.settings, shared: false });
						else f.grant.abort();
						active = playingNow = pending = false;
						break;
				}
				await Promise.resolve();
				assert(f.el.paused !== playingNow, "only explicit live play may start audio");
				assert(!!f.media.metadata === active, "ownership follows actual authorization");
				assert(f.handlers.has("play") === active, "Play remains bound while suspended");
				assert(!active || f.log.filter((x) => x === "open").length === 1, "single live item");
			},
			end: () => f.grant.abort(),
		};
	},
	async act(s, op) {
		await s.step(op);
	},
	observe: () => ({}),
	close(s) {
		s.end();
	},
});
export default test({
	id: "native-driver",
	hosts: { model },
	maxSteps: 28,
	concurrency: 2,
	choices: () => events.map((e) => choice(e)),
	act(w, op) {
		w.hosts.model.send(op);
	},
});
