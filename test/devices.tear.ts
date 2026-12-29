import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { scope, setup } from "./devices-fixture.mjs";

const events = [
	"refresh",
	"stopped",
	"starting",
	"active",
	"stopping",
	"reconnecting",
	"detach",
	"forged",
	"foreign",
	"disconnect",
	"connect",
] as const;
const model = host({
	async open() {
		const f = setup();
		let flight: Promise<string> | undefined;
		let attached = true,
			connected = true,
			listed = false,
			phase = "stopped";
		return {
			async step(action: (typeof events)[number]) {
				switch (action) {
					case "disconnect":
						f.hub.reset();
						connected = attached = listed = false;
						break;
					case "connect":
						f.hub.enable();
						connected = true;
						break;
					case "refresh": {
						flight = f.hub.refresh();
						listed = connected;
						break;
					}
					case "detach":
						f.grant.abort();
						attached = false;
						break;
					case "forged":
						await f.hub.activate("start-voice", new Event("click"), undefined, scope);
						break;
					case "foreign":
						assert(!f.hub.offer("start-voice", { ...scope, session: "foreign" }), "separate scope");
						break;
					default:
						f.phase(action);
						phase = action;
				}
				await Promise.resolve();
				await flight;
				const s = f.hub.snapshot(scope);
				assert(s.canStartVoice === (attached && phase === "stopped"), "only idle authenticated voice starts");
				assert(s.canSelectInput === s.canStartVoice, "no hot swap");
				assert(s.devices.length === (listed ? 2 : 0), "discovery follows opt-in");
				assert(
					f.calls.every((x) => x === "list"),
					"no playback or capture",
				);
			},
			close: () => f.hub.reset(),
		};
	},
	async act(f, event) {
		await f.step(event);
	},
	observe: () => ({}),
	close(f) {
		f.close();
	},
});
export default test({
	id: "device-authority",
	hosts: { model },
	maxSteps: 25,
	concurrency: 2,
	choices: () => events.map((op) => choice(op)),
	act(w, op) {
		w.hosts.model.send(op);
	},
});
