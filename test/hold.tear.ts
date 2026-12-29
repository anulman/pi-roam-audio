import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { followOutput } from "../hold.ts";

const transitions = host({
	open() {
		const session = Object.assign(new EventTarget(), { type: "play-and-record", state: "active" });
		const mediaSession = { playbackState: "none" };
		const page = { visibilityState: "visible" };
		const nav = { audioSession: session, mediaSession };
		const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
		Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
		Object.assign(globalThis, { document: page });
		const ctx = {
			state: "running",
			currentTime: 0,
			resume() {
				throw Error("passive only");
			},
		};
		let eligible = true,
			waiting = false,
			stopped = false,
			holding = false,
			ended = false;
		const watch = followOutput(
			ctx,
			(flag) => {
				waiting = flag;
			},
			() => {
				assert(!stopped, "once");
				stopped = true;
				waiting = false;
			},
		);
		const reset = () => {
			watch.clear();
			session.type = "play-and-record";
			session.state = "active";
			mediaSession.playbackState = "none";
			page.visibilityState = "hidden";
			ctx.state = "running";
			eligible = true;
			waiting = stopped = holding = ended = false;
			watch.visibility();
		};
		reset();
		return {
			step(op) {
				if (ended || op === "reset") reset();
				if (op === "pause") mediaSession.playbackState = "paused";
				if (op === "mute") session.type = "auto";
				if (op === "call") {
					session.state = "interrupted";
					session.dispatchEvent(new Event("statechange"));
				}
				if (op === "drift") ctx.currentTime += 1;
				if (op === "visible") page.visibilityState = "visible";
				if (op === "hidden") page.visibilityState = "hidden";
				if (op === "return") ctx.state = "running";
				if (op === "interrupt") ctx.state = "interrupted";
				if (op === "stop") {
					watch.clear();
					ended = true;
					return;
				}
				const active =
					session.type === "play-and-record" &&
					session.state === "active" &&
					mediaSession.playbackState !== "paused";
				const blocked = ctx.state !== "running" || holding;
				if (op === "hidden") eligible = true;
				if (blocked && (!eligible || !active || op === "tap" || (op === "drift" && holding))) ended = true;
				if (holding && op === "return") eligible = false;
				holding = !ended && ctx.state !== "running";
				if (!stopped) {
					if (op === "visible" || op === "hidden") watch.visibility();
					else watch.check(op === "tap");
				}
				assert(stopped === ended, "loss-on-policy");
				assert(waiting === holding, "only-hold-active-duplex");
			},
			snapshot: () => ({ waiting, stopped }),
			close() {
				watch.clear();
				if (original) Object.defineProperty(globalThis, "navigator", original);
				else Reflect.deleteProperty(globalThis, "navigator");
			},
		};
	},
	act(s, op) {
		s.step(op);
	},
	observe: (s) => s.snapshot(),
	close: (s) => s.close(),
});
export default test({
	id: "passive",
	hosts: { transitions },
	maxSteps: 40,
	concurrency: 2,
	choices: () =>
		[
			"interrupt",
			"interrupt",
			"interrupt",
			"visible",
			"hidden",
			"return",
			"pause",
			"call",
			"mute",
			"stop",
			"tap",
			"drift",
			"reset",
		].map((op) => choice(op)),
	act(w, op) {
		w.hosts.transitions.send(op);
	},
	check(w) {
		const s = w.snapshots.transitions;
		assert(!(s.waiting && s.stopped), "no-retained-stopped-source");
	},
});
