import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { createCoordinator } from "../coordinator.ts";

const model = host({
	open() {
		const doc = Object.assign(new EventTarget(), { visibilityState: "visible" }),
			win = new EventTarget();
		Object.assign(globalThis, { window: win, document: doc });
		let opted = true,
			present = true,
			token = 1,
			gesture = 0,
			available = 0,
			closed = 0,
			attached = 0;
		let revoke: (() => void) | undefined;
		let signal: AbortSignal | undefined;
		const client = {
			prepare: () => (opted ? String(token) : false),
			gesture() {
				gesture++;
				return () => gesture--;
			},
			ready(output) {
				revoke = output.revoke;
				gesture--;
				available++;
			},
			closed() {
				available--;
				closed++;
			},
		};
		const c = createCoordinator(() => (present ? client : undefined));
		const ctx = Object.assign(new EventTarget(), { state: "running", sampleRate: 48000 });
		let handle: ReturnType<typeof c.begin>,
			old: ReturnType<typeof c.begin>,
			pending = 0,
			active = false;
		function cancel() {
			pending = 0;
			active = false;
			handle?.cancel();
		}
		return {
			close: () => c.dispose(),
			step(op) {
				if (op === "begin") {
					old = handle;
					cancel();
					pending = present && opted && doc.visibilityState === "visible" ? token : 0;
					handle = c.begin();
				}
				if (op === "stale") {
					old?.attach(ctx);
					old?.cancel();
				}
				if (op === "attach") {
					if (pending === token) {
						active = true;
						attached++;
					}
					pending = 0;
					handle?.attach(ctx);
				}
				if (op === "cancel") cancel();
				if (op === "revoke" && active) {
					revoke();
					active = false;
				}
				if (op === "account") {
					token++;
					if (active) cancel();
				}
				if (op === "opt") {
					token++;
					opted = !opted;
					if (active) cancel();
				}
				if (op === "plugin") {
					present = !present;
					pending = 0;
					active = false;
					c.changed();
				}
				if (op === "hide" || op === "show") {
					pending = 0;
					doc.visibilityState = op === "hide" ? "hidden" : "visible";
					doc.dispatchEvent(new Event("visibilitychange"));
				}
				if (op === "leave") {
					pending = 0;
					active = false;
					win.dispatchEvent(new Event("pagehide"));
				}
				if (signal && !active) assert(signal.aborted, "revoked-synchronously");
				signal = handle?.attached();
				assert(!old?.attached(), "no-stale-signal");
				assert(Boolean(signal && !signal.aborted) === active, "signal-iff-attached");
				assert(gesture === Number(!!pending), "one-pending");
				assert(available === Number(active), "one-active");
				assert(closed + available === attached, "one-close");
			},
			snap: () => gesture + available,
		};
	},
	act(s, op) {
		s.step(op);
	},
	observe: (s) => s.snap(),
	close: (s) => s.close(),
});
export default test({
	id: "lease",
	hosts: { model },
	maxSteps: 40,
	concurrency: 2,
	choices: () =>
		[
			"begin",
			"begin",
			"attach",
			"attach",
			"stale",
			"cancel",
			"revoke",
			"account",
			"opt",
			"plugin",
			"hide",
			"show",
			"leave",
		].map((v) => choice(v)),
	act(w, op) {
		w.hosts.model.send(op);
	},
	check(w) {
		assert(w.snapshots.model <= 1, "single-lease");
	},
});
