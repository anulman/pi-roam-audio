import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { scope } from "./native-ipc-fixture.mjs";

const ranges = {
	"bytes=0-0": [0, 1],
	"bytes=63-": [63, 1],
	"bytes=0-63": [0, 64],
	"bytes=62-100": [62, 2],
	"bytes=64-": null,
	"bytes=-1": null,
	"bytes=4-3": null,
	"bytes=3.5-9": null,
};
const transport = host({
	open() {
		let active = new AbortController();
		let pulls = 0;
		return {
			async step(op: keyof typeof ranges | "stop" | "restart") {
				if (op === "stop") return active.abort();
				if (op === "restart") {
					active.abort();
					active = new AbortController();
					return;
				}
				const { signal } = active;
				const expected = ranges[op];
				let requests = 0;
				const fetch = scope((_, [port]) => {
					port.onmessage = ({ data }) => {
						if (!data) return port.close();
						requests++;
						pulls++;
						const [offset, length] = data;
						port.postMessage(new Uint8Array(length).fill(offset));
					};
					port.postMessage({ protocol: "pi-audio/1", size: 64, mime: "audio/flac" });
				});

				const response = await fetch({ range: op, signal });
				assert(response.status === (signal.aborted ? 410 : expected ? 206 : 416), "range status");
				assert(requests === 0, "no pull before demand");
				if (signal.aborted || !expected) return;
				const bytes = new Uint8Array(await response.arrayBuffer());
				assert(requests === 1 && bytes.length === expected[1] && bytes[0] === expected[0], "correct range");
			},
			observe: () => pulls,
		};
	},
	act(s, op) {
		return s.step(op);
	},
	observe: (s) => s.observe(),
	close() {},
});
export default test({
	id: "native-ipc",
	hosts: { transport },
	maxSteps: 20,
	concurrency: 2,
	choices: () => [...Object.keys(ranges), "stop", "restart"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.transport.send(op);
	},
});
