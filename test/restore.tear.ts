import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { scope, setup } from "./devices-fixture.mjs";

const actions = ["open", "mute", "stop", "closing", "invalid", "suspend", "enable", "revoke", "capture"] as const;
const model = host({
	async open() {
		const f = setup();
		let muted = false;
		let enabled = true;
		let phase = "stopped";
		let valid = true;
		f.adapter.muted = () => muted;
		return {
			step(event: (typeof actions)[number]) {
				switch (event) {
					case "open":
					case "mute":
						phase = "active";
						muted = event === "mute";
						f.phase(phase);
						break;
					case "stop":
					case "closing":
						phase = event === "stop" ? "stopped" : "stopping";
						f.phase(phase);
						break;
					case "suspend":
						enabled = false;
						f.hub.suspend();
						break;
					case "enable":
						enabled = true;
						f.hub.enable();
						break;
					case "revoke":
						valid = false;
						f.grant.abort();
						break;
					case "invalid":
						assert(!f.hub.checkpoint({ ...scope, session: "other" }), "wrong session");
						break;
					case "capture":
						break;
				}
				const saved = f.hub.checkpoint(scope);
				const expected = valid && enabled && phase === "active" ? (muted ? "muted" : "open") : undefined;
				assert(saved?.voice === expected, "only active voice, with original mute state");
				assert(!f.calls.length, "no ambient audio");
			},
			close: () => f.hub.reset(),
		};
	},
	async act(f, action) {
		f.step(action);
	},
	observe: () => ({}),
	close: (f) => f.close(),
});
export default test({
	id: "restore",
	hosts: { model },
	maxSteps: 16,
	concurrency: 2,
	choices: () => actions.map((o) => choice(o)),
	act(w, action) {
		w.hosts.model.send(action);
	},
});
