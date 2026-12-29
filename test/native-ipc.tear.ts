import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { RangeBudget } from "../native-frame.ts";

const page = 262144;
const cases = {
	first: [0, 1],
	last: [63, 1],
	all: [0, 64],
	zero: [1, 0],
	negative: [-1, 1],
	outside: [64, 1],
	partial: [62, 3],
	fraction: [1, 1.5],
	oversize: [0, page + 1],
	short: [3, 2],
	late: [4, 2],
	stop: [0, 1],
	restart: [2, 2],
};
const transport = host({
	open() {
		let active = new AbortController();
		let calls = 0;
		let invalid = false;
		let budget: RangeBudget;
		const fresh = () => {
			active.abort();
			active = new AbortController();
			const ctl = active;
			budget = new RangeBudget({
				size: 64,
				mime: "audio/flac",
				async read(at, n, signal) {
					if (signal.aborted || !Number.isInteger(n) || n <= 0 || at < 0 || at + n > 64) invalid = true;
					calls++;
					if (at === 4) ctl.abort();
					return new Uint8Array(at === 3 ? n - 1 : n).fill(at);
				},
			});
		};
		fresh();
		return {
			async step(op: keyof typeof cases) {
				if (op === "stop") active.abort();
				if (op === "restart") fresh();
				const [offset, n] = cases[op];
				const { signal } = active;
				const valid =
					!active.signal.aborted && Number.isInteger(n) && n > 0 && n <= page && offset >= 0 && offset + n <= 64;
				const deliver = valid && op !== "late" && op !== "short";

				const bytes = await budget.read(offset, n, active.signal).catch(() => null);
				assert(!invalid, "only validated requests reach provider");
				assert(bytes ? deliver : !deliver || signal.aborted, "only complete live chunks");
				if (bytes) {
					assert(bytes.byteLength === n && bytes[0] === offset, "correct range");
					structuredClone(bytes, { transfer: [bytes.buffer] });
					assert(bytes.buffer.byteLength === 0, "transfer ownership");
				}
			},
			observe: () => calls,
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
	choices: () => Object.keys(cases).map((op) => choice(op)),
	act(w, op) {
		w.hosts.transport.send(op);
	},
});
