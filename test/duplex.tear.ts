import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { setup } from "./driver-fixture.mjs";

const events = ["attach", "detach", "quiet", "loud", "pause", "play", "revoke"] as const;
const model = host({
	async open() {
		const f = setup();
		f.play();
		await Promise.resolve();
		let lease: ReturnType<typeof f.begin>;
		let quiet = false,
			live = true,
			playing = true;
		return {
			async step(op: (typeof events)[number]) {
				switch (op) {
					case "attach":
						if (!lease) {
							lease = f.begin();
							lease?.attach(f.ctx);
						}
						break;
					case "detach":
						lease?.cancel();
						lease = undefined;
						break;
					case "quiet":
					case "loud":
						quiet = op === "quiet";
						f.client.dispatch({ ...f.settings, quiet });
						break;
					case "revoke":
						live = false;
						f.grant.abort();
						break;
					case "pause":
					case "play":
						playing = op === "play";
						f.client.dispatch({ type: op });
						break;
				}
				await Promise.resolve();
				assert(!f.el.paused === (live && playing), "music intent independent of voice");
				assert(f.log.filter((x) => x === "attach").length <= 1, "no second player attachment");
				assert(f.log.filter((x) => x === "open").length === 1, "no reopen on speech");
				const state = f.client.snapshot();
				assert(state.prepared === (live && !!lease), "retired voice has no hidden start grant");
				if (live && lease) assert(state.gain === (quiet ? 0.2 : 1), "speech gain");
				if (live && !lease) assert(state.gain === undefined || state.gain === 1, "no duck after speech ends");
			},
			end: () => f.grant.abort(),
		};
	},
	async act(s, op) {
		await s.step(op);
	},
	observe: () => ({}),
	close: (s) => s.end(),
});
export default test({
	id: "direct-to-duplex",
	hosts: { model },
	maxSteps: 26,
	concurrency: 2,
	choices: () => events.map((e) => choice(e)),
	act(w, op) {
		w.hosts.model.send(op);
	},
});
