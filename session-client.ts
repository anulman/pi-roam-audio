import type { Driver } from "./driver-contract.ts";
import { position } from "./session-clock.ts";
import type { Listener, Report, TransportView } from "./transport-contract.ts";

export function listeners(
	driver: Pick<Driver, "snapshot" | "dispatch" | "continueAfterGap"> & { switchFrom(): object | undefined },
	live: () => boolean,
) {
	let owner: Listener | undefined;
	let candidate: Listener | undefined;
	let previous = 1;
	return (initial: TransportView, prior?: Listener): Listener | undefined => {
		if (owner !== prior || candidate || !live()) return;
		const origin = prior?.active ? driver.switchFrom() : undefined;
		const from = prior?.tab;
		if (prior && !origin) return;
		if (!prior) previous = driver.snapshot().rate ?? 1;
		const { guard, barrier, revision } = initial;
		let key = initial.key,
			epoch = initial.epoch;
		let lease: string | undefined;
		let issued: Report | undefined;
		let phase: "joining" | "playing" | "rejoining" = "joining";
		let align = false;
		let tab: string = crypto.randomUUID();
		const listener: Listener = {
			get tab() {
				return tab;
			},
			get active() {
				return owner === listener && phase === "playing";
			},
			get resumable() {
				return owner === listener && phase !== "joining";
			},
			interrupt() {
				if (!this.resumable) return;
				tab = crypto.randomUUID();
				phase = "rejoining";
				lease = undefined;
				issued = undefined;
			},
			release() {
				if (candidate === listener) candidate = undefined;
				if (owner !== listener) return;
				candidate = undefined;
				owner = undefined;
				if (driver.snapshot().rate !== previous) driver.dispatch({ type: "rate", rate: previous });
			},
			rejected(report) {
				if ((owner !== listener && candidate !== listener) || issued !== report) return false;
				issued = undefined;
				return report.op !== "ended";
			},
			advance(view, now, source) {
				const staged = candidate === listener;
				if ((!staged && owner !== listener) || !live()) return;
				const leave = (message?: string) => {
					this.release();
					source.leave(message);
					return undefined;
				};
				if (view.guard !== guard || view.barrier !== barrier || (lease && view.lease !== lease)) return leave();
				if (
					staged &&
					(!owner?.active ||
						owner.tab !== from ||
						driver.switchFrom() !== origin ||
						view.key !== key ||
						view.revision !== revision ||
						view.epoch !== epoch)
				)
					return leave("Switch canceled. Play here to try again.");
				if (issued && issued.seq > view.seq && issued.epoch === view.epoch && issued.revision === view.revision)
					return;
				if (staged && lease && (view.local !== "buffering" || issued?.op !== "join" || issued.seq !== view.seq))
					return leave();
				issued = undefined;
				const request = (op: Report["op"], fields?: Pick<Report, "barrier" | "guard" | "duration">) => {
					issued = {
						lease: view.lease,
						seq: view.seq + 1,
						epoch: view.epoch,
						revision: view.revision,
						op,
						...fields,
					};
					return issued;
				};
				const before = driver.snapshot();
				if (phase === "playing" && (before.phase === "paused" || before.phase === "suspended")) return leave();
				if (phase === "rejoining" && before.phase !== "buffering" && before.phase !== "playing") return leave();
				if (!lease) {
					if (phase === "joining" && (view.key !== key || view.epoch !== epoch))
						return leave("Selection changed. Play again to join.");
					lease = view.lease;
					return request("join", { guard, barrier });
				}
				if (view.local === "paused") return leave();
				if (staged) {
					candidate = undefined;
					owner = listener;
				}
				const pos = position(view, view.duration, now) / 1000;
				const seek = epoch !== view.epoch || phase === "rejoining";
				const start = phase === "joining" || key !== view.key || (seek && before.phase === "ended");
				const recover = phase === "rejoining";
				phase = "playing";
				key = view.key;
				epoch = view.epoch;
				const applyRate = () =>
					(before.rate ?? 1) === view.rate || driver.dispatch({ type: "rate", rate: view.rate });
				if (!staged && !applyRate()) return leave("Playback speed unavailable.");
				if (start || seek) align = true;
				if (start) {
					if (!source.start(pos)) return leave("Could not start this track. Tap Play here to retry.");
				} else if (recover && before.phase === "buffering" && before.id) driver.continueAfterGap?.(before.id);
				if (!this.active) return;
				if (staged && !applyRate()) return leave("Playback speed unavailable.");
				const snap = driver.snapshot();
				switch (snap.phase) {
					case "loading":
					case "buffering":
						align = true;
						return view.local === "playing" ? request("stall") : undefined;
					case "playing": {
						if (align && snap.seekable) {
							align = false;
							if (Math.abs(pos - snap.position) > 0.25 && !driver.dispatch({ type: "seek", position: pos }))
								return leave("Unable to synchronize playback.");
						}
						if (view.local === "playing") return;
						const duration = Math.round(snap.duration * 1000);
						return request("ready", duration > 0 && duration <= 2147483647 ? { duration } : undefined);
					}
					case "ended":
						if (view.duration) return;
						if (!view.manage) return leave();
						return request("ended");
					case "error":
						return leave("Playback failed. Tap Play here to retry.");
					default:
						return leave();
				}
			},
		};
		if (prior) candidate = listener;
		else owner = listener;
		return listener;
	};
}
