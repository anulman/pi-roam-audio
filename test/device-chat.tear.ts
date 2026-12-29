import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { deviceRequests } from "../device-chat-model.ts";

const events = ["list", "setup", "remove", "reconnect", "output", "input", "revoke", "replace", "play"] as const;
const model = host({
	async open() {
		let connected = true,
			version = 1,
			handle: string | undefined,
			expected = 0,
			plays = 0;
		const port = {
			async refresh() {
				return "ok";
			},
			snapshot() {
				return {
					status: "ok",
					route: "direct",
					voice: "stopped",
					devices: [
						{
							kind: "output",
							handle: `private-${version}`,
							deviceId: "raw-device",
							label: "Studio",
							selectable: true,
							active: false,
							requested: false,
						},
					],
				};
			},
			offer() {
				return () => {
					plays++;
				};
			},
		};
		function bind() {
			return deviceRequests(port, { session: "s", conversation: "c" }, () => connected);
		}
		let request = bind(),
			previous: { valid(): boolean } | undefined,
			sequence = 0;
		const step = async (event: (typeof events)[number]) => {
			if (event === "reconnect") {
				connected = true;
				expected = 0;
				request = bind();
				previous = undefined;
				return;
			}
			if (event === "remove" || event === "replace") {
				version++;
				return;
			}
			if (event === "revoke") {
				connected = false;
				return;
			}
			const target = event === "input" || event === "output";
			const { report, card } = await request(String(++sequence), {
				cmd: event,
				handle: target ? handle : undefined,
			});
			assert(
				!JSON.stringify(report).includes("raw-device") && !JSON.stringify(report).includes("private-"),
				"never send local identifiers",
			);
			assert(!previous?.valid(), "previous controls inert");
			previous = card;
			assert(!plays, "no action without a gesture");
			if (!connected || (target && handle && (expected !== version || event === "input"))) {
				assert(report.status === "stale" && !card, "old handle or authority rejected");
				return;
			}
			if (event === "list") {
				handle = report.devices[0].handle;
				expected = version;
				assert(report.devices[0].label === "Studio", "explicit discovery");
			} else assert(!report.devices, "other requests never return labels");
			assert(!!card, "current request stages a control");
		};
		let serial = Promise.resolve();
		return (event: (typeof events)[number]) => {
			serial = serial.then(() => step(event));
			return serial;
		};
	},
	async act(step, event) {
		await step(event);
	},
	observe: () => ({}),
	close() {},
});
export default test({
	id: "audio-device-chat",
	hosts: { model },
	maxSteps: 30,
	concurrency: 2,
	choices: () => events.map((e) => choice(e)),
	act(w, op) {
		w.hosts.model.send(op);
	},
});
