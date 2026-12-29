import { offerOutput } from "../lease.ts";

export function setup(fail = false) {
	const audioSession = Object.assign(new EventTarget(), { type: "play-and-record", state: "active" });
	const top = { playbackState: "none" },
		media = { playbackState: "none" };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaSession: top, audioSession } });
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
	Object.assign(globalThis, { window: new EventTarget(), document: doc });
	const owner = {};
	const view = Object.assign(new EventTarget(), {
		navigator: { mediaSession: media },
		document: owner,
		HTMLAudioElement: class {
			ownerDocument = owner;
			readyState = 0;
			networkState = 0;
			currentSrc = "blob:primer";
			paused = true;
			hasAttribute() {
				return false;
			}
			querySelector() {
				return null;
			}
			pause() {
				this.paused = true;
			}
		},
	});
	view.document.defaultView = view;
	const el = new view.HTMLAudioElement();
	const nodes = new Set(),
		levels = [];
	let bound;
	const context = Object.assign(new EventTarget(), {
		state: "running",
		currentTime: 2,
		sampleRate: 48000,
		destination: {},
		createMediaElementSource(element) {
			if (bound === element) throw Error("reused");
			bound = element;
			return {
				connect() {
					nodes.add(this);
				},
				disconnect() {
					nodes.delete(this);
				},
			};
		},
		createGain() {
			return {
				gain: {
					setTargetAtTime(...x) {
						levels.push(x);
					},
				},
				connect() {
					if (fail) throw Error("connect");
					nodes.add(this);
				},
				disconnect() {
					nodes.delete(this);
				},
			};
		},
		async decodeAudioData() {
			return { duration: 1, length: 48000, numberOfChannels: 1 };
		},
	});
	const { output } = offerOutput(context, { closed() {} }, { decoding: false }, () => {});
	function hide() {
		doc.visibilityState = "hidden";
		doc.dispatchEvent(new Event("visibilitychange"));
	}
	return { el, output, view, context, hide, media, top, audioSession, nodes, levels };
}
