import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { playing, setup } from "./driver-fixture.mjs";

const events = ["move", "quiet", "publish", "pause", "play", "waiting", "visible", "seek", "stop"] as const;
const model = host({
	async open() {
		const f = setup();
		await playing(f);
		let active = true,
			quiet = false,
			paused = false;
		return {
			queue: Promise.resolve(),
			async step(op) {
				if (op === "stop") {
					active = false;
					f.client.dispatch({ type: "stop" });
				}
				if (!active) {
					f.el.dispatchEvent(new Event("timeupdate"));
					assert(!f.media.metadata, "retired controls released");
					return;
				}
				if (op === "move" && !paused) f.el.currentTime += 0.347;
				if (op === "quiet") {
					quiet = !quiet;
					f.client.dispatch({ ...f.settings, quiet });
				}
				if (op === "seek") {
					f.el.dispatchEvent(new Event("seeking"));
					f.el.currentTime = f.el.currentTime > 32 ? 23 : 73;
					f.el.dispatchEvent(new Event("seeked"));
				}
				if (op === "pause") {
					f.client.dispatch({ type: "pause" });
					paused = true;
				}
				if (op === "play" && paused) {
					f.client.dispatch({ type: "play" });
					paused = false;
				}
				if (op === "publish") f.el.dispatchEvent(new Event("timeupdate"));
				if (op === "visible") f.visibility("visible");
				if (op === "waiting") f.el.dispatchEvent(new Event("waiting"));
				await Promise.resolve();
				assert(f.el.paused === paused, "no manufactured resume");
				if (op === "quiet" || op === "publish" || op === "seek") {
					assert(f.media.position.position === f.el.currentTime, "published position matches real element");
					assert(f.client.snapshot().position === f.el.currentTime, "Music sees real position");
				}
			},
			close() {
				f.grant.abort();
			},
		};
	},
	async act(s, op) {
		s.queue = s.queue.then(() => s.step(op));
		await s.queue;
	},
	observe() {
		return {};
	},
	close(s) {
		s.close();
	},
});
export default test({
	id: "media-clock",
	hosts: { model },
	maxSteps: 22,
	concurrency: 2,
	choices: () => events.map((op) => choice(op)),
	act(w, op) {
		w.hosts.model.send(op);
	},
});
