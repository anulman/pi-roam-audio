import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { position, SessionPool } from "../session-clock.ts";

const actions = [
	"join",
	"ready",
	"pause",
	"stall",
	"stop",
	"seek",
	"fast",
	"slow",
	"reset",
	"close",
	"restart",
	"restrict",
	"wait",
] as const;
const operations = actions.flatMap((op) => [0, 1].map((page) => ({ op, page })));
const clock = host({
	open() {
		let restricted = false;
		const open = (resume?: { pos: number; rate: number }) =>
			new SessionPool().open("test", {
				resume,
				speed: restricted ? undefined : { options: [0.5, 1, 2] },
				current: () => ({ key: "item", duration: 90000 }),
				duration() {},
				next: () => false,
			});
		let room = open();
		let pages = [room.open(), room.open()];
		const playing = new Set<number>(),
			joined = new Set<number>();
		let pos = 0,
			rate = 1,
			now = 0;
		return {
			step({ op, page }: (typeof operations)[number]) {
				const p = pages[page]!;
				now += 100;
				if (playing.size) pos += 100 * rate;
				const previous = room.view(p);
				switch (op) {
					case "stop":
						room.shared({ op }, now);
						playing.clear();
						joined.clear();
						break;
					case "fast":
					case "slow": {
						const requested = op === "fast" ? 2 : 0.5;
						assert(room.shared({ op: "rate", rate: requested }, now) === !restricted, "provider speed");
						if (!restricted) rate = requested;
						break;
					}
					case "reset":
						if (!joined.size) pos = 0;
						room.shared({ op }, now);
						break;
					case "seek":
						pos = 500;
						playing.clear();
						room.shared({ op, pos }, now);
						break;
					case "restrict":
					case "restart": {
						const saved = room.snapshot(now)!;
						assert(saved.playing === Boolean(playing.size), "checkpoint cadence");
						if (op === "restrict") {
							restricted = !restricted;
							rate = 1;
						}
						room.dispose();
						room = open(saved);
						pages = [room.open(), room.open()];
						assert(!room.report(p, { op: "join" }, now, { manage: true, guard: "guard" }), "retired lease");
						joined.clear();
						playing.clear();
						now = 0;
						break;
					}
					case "close":
						room.close(p, now);
						pages[page] = room.open();
						assert(!room.report(p, { op: "join" }, now, { manage: true, guard: "guard" }), "closed lease");
						playing.delete(page);
						joined.delete(page);
						break;
					case "wait":
						break;
					default:
						room.report(p, { op }, now, { manage: true, guard: "guard" });
						if (op === "join") joined.add(page);
						if (op === "ready" && joined.has(page)) playing.add(page);
						if (op === "stall" || op === "pause") playing.delete(page);
						if (op === "pause") joined.delete(page);
				}
				const after = room.view(pages[page]!);
				assert(after.playing === playing.size && after.joined === joined.size, "membership");
				assert(
					(after.barrier !== previous.barrier) ===
						(op === "restrict" || op === "restart" || op === "stop" || (op === "reset" && !joined.size)),
					"continuation barrier",
				);
				assert(position(after, 90000, now) === pos, "playhead advances only with confirmed output");
				assert(after.rate === rate, "shared speed");
			},
		};
	},
	act: (s, op: (typeof operations)[number]) => s.step(op),
	observe: () => ({}),
	close() {},
});
export default test({
	id: "session-clock",
	hosts: { clock },
	maxSteps: 32,
	choices: () => operations.map((action) => choice(action)),
	act(w, op) {
		w.hosts.clock.send(op);
	},
});
