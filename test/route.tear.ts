import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { route } from "../route.ts";

const model = host({
	open() {
		const provider = {},
			client = {},
			other = {};
		const make = () => route(provider, client, () => true);
		let pair = make();
		let previous: ReturnType<typeof make> | undefined;
		let bound: AbortSignal | undefined;
		let grant = new AbortController();
		let expected = false;
		return {
			close: () => pair.close(),
			step(op) {
				const receiver = { prepare: () => false, ready() {}, closed() {} };
				if (op === "bind") {
					const result = pair.client.client(client, receiver, grant.signal);
					assert(Boolean(result) === (!expected && !grant.signal.aborted), "one-client-with-permission");
					if (result) {
						bound = result;
						expected = true;
					}
				}
				if (op === "revoke") {
					grant.abort();
					expected = false;
				}
				if (op === "renew" && grant.signal.aborted) grant = new AbortController();
				if (op === "swap") {
					pair.close();
					previous = pair;
					pair = make();
					expected = false;
				}
				if (op === "wrong") {
					assert(!pair.provider.provider(client), "client-cannot-provide");
					assert(!pair.client.client(other, receiver, grant.signal), "wrong-client");
				}
				if (previous) {
					assert(!previous.provider.provider(provider), "stale-provider");
					assert(!previous.client.client(client, receiver, grant.signal), "stale-client");
				}
				assert(Boolean(bound && !bound.aborted) === expected, "current-binding");
			},
			snap: () => expected,
		};
	},
	act(s, op) {
		s.step(op);
	},
	observe: (s) => s.snap(),
	close: (s) => s.close(),
});
export default test({
	id: "route",
	hosts: { model },
	maxSteps: 32,
	concurrency: 2,
	choices: () => ["bind", "revoke", "renew", "swap", "wrong"].map((x) => choice(x)),
	act(w, op) {
		w.hosts.model.send(op);
	},
	check(w) {
		assert(typeof w.snapshots.model === "boolean", "observable");
	},
});
