import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { setup } from "./native-fixture.mjs";

const model = host({
	open() {
		const f = setup();
		const route = f.output.native(f.el);
		assert(!!route, "accepted-empty-primer");
		return { ...f, route, alive: true };
	},
	act(s, op) {
		const { route, output, view, el, context, audioSession, nodes } = s;
		if (op === "hide") s.hide();
		if (op === "pause") el.pause();
		if (op === "play" && s.alive) el.paused = false;
		if (op === "duck" || op === "restore")
			assert(route.gain(op === "duck" ? 0.2 : 1) === s.alive, "gain-only-while-authorized");
		if (op === "duplicate" && s.alive) assert(!output.native(new view.HTMLAudioElement()), "single-element");
		if (op === "frame" || op === "dispose" || op === "revoke" || op === "suspend" || op === "interrupt") {
			s.alive = false;
			if (op === "frame") view.dispatchEvent(new Event("pagehide"));
			if (op === "dispose") route.dispose();
			if (op === "revoke") output.revoke();
			if (op === "suspend" || op === "interrupt") {
				const t = op === "suspend" ? context : audioSession;
				t.state = op === "suspend" ? "suspended" : "interrupted";
				t.dispatchEvent(new Event("statechange"));
				t.state = op === "suspend" ? "running" : "active";
				t.dispatchEvent(new Event("statechange"));
			}
		}
		assert(route.signal.aborted !== s.alive, "route-lifetime");
		assert(nodes.size === (s.alive ? 2 : 0), "no-orphan");
		assert(s.alive || el.paused, "no-bypass");
	},
	observe: () => ({}),
	close(s) {
		s.output.revoke();
	},
});
export default test({
	id: "native",
	hosts: { model },
	maxSteps: 16,
	concurrency: 2,
	choices: () =>
		[
			"hide",
			"duck",
			"restore",
			"pause",
			"play",
			"play",
			"duplicate",
			"dispose",
			"frame",
			"suspend",
			"interrupt",
			"revoke",
		].map((x) => choice(x)),
	act(w, op) {
		w.hosts.model.send(op);
	},
});
