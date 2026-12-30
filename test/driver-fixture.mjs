import { createDriver } from "../driver.ts";
import { AudioMix } from "../system.ts";

export function setup() {
	const handlers = new Map();
	const media = {
		playbackState: "none",
		metadata: null,
		setActionHandler(k, v) {
			if (v) handlers.set(k, v);
			else handlers.delete(k);
		},
		setPositionState(v) {
			this.position = v;
		},
	};
	const view = {
		navigator: { mediaSession: media },
		MediaMetadata: class {
			constructor(data) {
				Object.assign(this, data);
			}
		},
	};
	const session = Object.assign(new EventTarget(), { state: "active", type: "play-and-record" });
	Object.defineProperty(globalThis, "navigator", {
		value: { audioSession: session, mediaSession: {}, userActivation: { isActive: true } },
		configurable: true,
	});
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
	Object.assign(globalThis, { window: new EventTarget(), document: doc });
	const log = [],
		levels = [];
	const el = Object.assign(new EventTarget(), {
		src: "",
		readyState: 0,
		paused: true,
		muted: false,
		currentTime: 0,
		duration: 190,
		ownerDocument: { defaultView: view },
		async play() {
			this.paused = false;
			this.readyState = 4;
			media.playbackState = "playing";
			log.push(this.src.startsWith("blob:") ? "gesture" : "play");
			if (this.block) return this.block;
		},
		pause() {
			this.paused = true;
			media.playbackState = "paused";
		},
		removeAttribute() {
			this.src = "";
		},
		load() {
			this.readyState = 0;
			this.currentTime = 0;
			this.ended = false;
		},
	});
	const done = new AbortController();
	const frame = Object.assign(new EventTarget(), {
		ready: Promise.resolve(true),
		signal: done.signal,
		createAudio: () => el,
		open(file, signal) {
			log.push("open");
			signal.addEventListener("abort", () => log.push("cancel"));
			return `https://example.test/${file.id}`;
		},
		dispose() {
			done.abort();
		},
	});
	const ctx = Object.assign(new EventTarget(), {
		state: "running",
		currentTime: 0,
		destination: {},
		resume() {
			throw Error("unexpected wake");
		},
		createGain() {
			return {
				gain: {
					setTargetAtTime(g) {
						levels.push(g);
					},
				},
				connect() {},
				disconnect() {},
			};
		},
		createMediaElementSource() {
			log.push("attach");
			return {
				connect() {},
				disconnect() {
					log.push("detach");
				},
			};
		},
	});
	const grant = new AbortController();
	const mix = new AudioMix();
	globalThis.AudioContext = class extends EventTarget {
		constructor() {
			super();
			Object.assign(this, ctx);
		}
		async close() {
			this.state = "closed";
			log.push("close");
		}
	};
	const shared = mix.acquire();
	const { client, begin, quarantine } = createDriver(grant.signal, () => true, mix, undefined, frame);
	const settings = { type: "configure", shared: true, duck: true, quiet: false, lock: true };
	client.dispatch(settings);
	const action = (action, options = {}) => handlers.get(action)?.({ action, ...options });
	const item = (id) => ({ id, title: id, size: 8192, mime: "audio/flac", read: async (_, n) => new Uint8Array(n) });
	const play = () => client.dispatch({ type: "play", selection: { current: item("A"), next: item("B") } });
	const visibility = (state) => {
		doc.visibilityState = state;
		doc.dispatchEvent(new Event("visibilitychange"));
	};
	const transition = (state, node = shared) => {
		node.state = state;
		node.dispatchEvent(new Event("statechange"));
	};
	const seek = (time) => {
		el.currentTime = time;
		el.dispatchEvent(new Event("timeupdate"));
	};
	return {
		media,
		action,
		levels,
		handlers,
		session,
		log,
		ctx: shared,
		mix,
		el,
		frame,
		client,
		grant,
		begin,
		quarantine,
		visibility,
		transition,
		play,
		settings,
		seek,
	};
}
export async function playing(f) {
	const lease = f.begin();
	lease.attach(f.ctx);
	await Promise.resolve();
	f.visibility("hidden");
	f.play();
	await Promise.resolve();
	f.seek(34);
	return lease;
}
