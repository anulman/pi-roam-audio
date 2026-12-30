import { supportedRate } from "./rate.ts";
import type { Clock, Page, QueueProvider, SessionTransport, Speed } from "./transport-contract.ts";

const limit = 2_147_483_647;
export function position(clock: Clock, duration: number, now: number) {
	const elapsed = clock.playing ? Math.max(0, now - clock.at) * clock.rate : 0;
	return Math.min(duration || limit, clock.pos + Math.floor(elapsed));
}

function capability(speed?: Speed): Speed | undefined {
	if (!speed || typeof speed !== "object") return;
	if ("options" in speed) {
		if ("min" in speed || "max" in speed || !Array.isArray(speed.options)) return;
		const options = [...new Set(speed.options)];
		if (options.length > 1 && options.includes(1) && options.every(supportedRate))
			return Object.freeze({ options: Object.freeze(options) });
		return;
	}
	const { min, max } = speed;
	if (supportedRate(min) && supportedRate(max) && min <= 1 && max >= 1 && min < max)
		return Object.freeze({ min, max });
}
function accepts(speed: Speed | undefined, rate: number) {
	if (!speed || !supportedRate(rate)) return false;
	return "options" in speed ? speed.options.includes(rate) : rate >= speed.min && rate <= speed.max;
}

export class SessionPool {
	#owners = new Map<string, SessionTransport>();
	open(session: string, provider: QueueProvider, releaseRoom?: () => void) {
		const state: Clock = { epoch: 0, barrier: crypto.randomUUID(), pos: 0, at: 0, rate: 1, playing: 0, joined: 0 };
		const speed = capability(provider.speed);
		const saved = provider.resume;
		if (saved) {
			const track = provider.current();
			if (
				track &&
				Number.isSafeInteger(saved.pos) &&
				saved.pos >= 0 &&
				saved.pos <= (track.duration || limit) &&
				supportedRate(saved.rate)
			) {
				state.pos = saved.pos;
				if (accepts(speed, saved.rate)) state.rate = saved.rate;
			}
		}
		const pages = new Set<Page>();
		let retired = false;
		const here = (now: number) => position(state, provider.current()?.duration ?? 0, now);
		const anchor = (now: number) => {
			state.pos = here(now);
			state.at = now;
		};
		const release = () => {
			if (this.#owners.get(session) === transport) this.#owners.delete(session);
		};
		const local = (page: Page, next: Page["local"], now: number) => {
			anchor(now);
			state.playing += Number(next === "playing") - Number(page.local === "playing");
			state.joined += Number(next !== "paused") - Number(page.local !== "paused");
			if (!state.joined && page.local !== "paused") {
				state.epoch++;
				release();
			}
			page.local = next;
			return true;
		};
		const move = (now: number, pos: number, stop = false) => {
			if (retired) return false;
			state.pos = pos;
			state.at = now;
			state.epoch++;
			state.playing = 0;
			if (stop) {
				state.barrier = crypto.randomUUID();
				state.joined = 0;
				release();
			}
			for (const page of pages) if (page.local !== "paused") page.local = stop ? "paused" : "buffering";
			return true;
		};
		const finish = (now: number) => {
			const end = provider.current()?.duration || here(now);
			return provider.next() ? move(now, 0) : move(now, end, true);
		};
		const transport: SessionTransport = {
			get speed() {
				return speed;
			},
			get epoch() {
				return state.epoch;
			},
			open() {
				const p: Page = { lease: retired ? "" : crypto.randomUUID(), local: "paused", seq: 0 };
				if (!retired) pages.add(p);
				return p;
			},
			close(p, now) {
				if (!pages.delete(p)) return;
				p.lease = "";
				if (p.local !== "paused") local(p, "paused", now);
			},
			view(page) {
				return { ...page, ...state };
			},
			snapshot(now) {
				if (retired) return;
				return { pos: state.playing ? here(now) : state.pos, rate: state.rate, playing: state.playing > 0 };
			},
			delay(now) {
				if (retired || !state.playing) return;
				const duration = provider.current()?.duration;
				return duration ? Math.min(limit, Math.ceil((duration - here(now)) / state.rate)) : undefined;
			},
			advance(now) {
				return transport.delay(now) === 0 && finish(now);
			},
			change(now, stop) {
				return move(now, 0, stop);
			},
			shared(c, now) {
				if (retired) return false;
				const track = provider.current();
				if (!track) return false;
				switch (c.op) {
					case "seek":
						return (
							c.pos !== undefined &&
							Number.isSafeInteger(c.pos) &&
							c.pos >= 0 &&
							c.pos <= limit &&
							(!track.duration || c.pos < track.duration) &&
							move(now, c.pos)
						);
					case "stop":
						return move(now, here(now), true);
					case "reset":
						return !state.joined && move(now, 0, true);
					case "rate":
						if (c.rate === undefined || !accepts(speed, c.rate)) return false;
						anchor(now);
						state.rate = c.rate;
						return true;
					default:
						return false;
				}
			},
			report: (p, c, now, { guard, manage }) => {
				if (!pages.has(p)) return false;
				if (c.op === "pause") return p.local !== "paused" && local(p, "paused", now);
				const track = provider.current();
				if (!track) return false;
				switch (c.op) {
					case "join": {
						if (
							(c.guard !== undefined || c.barrier !== undefined) &&
							(c.guard !== guard || c.barrier !== state.barrier)
						)
							return false;
						const owner = this.#owners.get(session);
						if (
							(owner && owner !== transport) ||
							p.local !== "paused" ||
							(track.duration && here(now) >= track.duration)
						)
							return false;
						this.#owners.set(session, transport);
						return local(p, "buffering", now);
					}
					case "ready":
						if (p.local !== "buffering") return false;
						if (manage && !track.duration && c.duration && c.duration > here(now)) provider.duration(c.duration);
						return local(p, "playing", now);
					case "stall":
						return p.local === "playing" && local(p, "buffering", now);
					case "ended":
						return manage && p.local === "playing" && !track.duration && finish(now);
					default:
						return false;
				}
			},
			dispose() {
				if (retired) return;
				move(state.at, state.pos, true);
				for (const page of pages) page.lease = "";
				pages.clear();
				retired = true;
				releaseRoom?.();
			},
		};
		return transport;
	}
}
