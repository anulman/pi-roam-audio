import { createDuplex } from "../duplex/index.ts";
import { voiceSystem } from "../system.ts";
import { setup } from "./driver-fixture.mjs";

export async function muted(mode = "playing", hardware = false, startMuted = true, restore = false) {
	const f = setup();
	const voice = new AbortController();
	const room = { online: true, owner: true, awaiting: false };
	const events = [];
	const codes = [];
	const tap = Object.assign(new EventTarget(), {
		enabled: true,
		muted: false,
		readyState: "live",
		async applyConstraints() {},
		stop() {
			this.readyState = "ended";
		},
	});
	const input = { getTracks: () => [tap], getAudioTracks: () => [tap] };
	const processors = [];
	f.media.setMicrophoneActive = () => {};
	navigator.mediaSession = f.media;
	navigator.mediaDevices = Object.assign(new EventTarget(), {
		async enumerateDevices() {
			return [];
		},
		async getUserMedia() {
			events.push("capture");
			return input;
		},
	});
	Object.assign(globalThis, {
		addEventListener: window.addEventListener.bind(window),
		removeEventListener: window.removeEventListener.bind(window),
	});
	Object.defineProperty(document, "hidden", { get: () => document.visibilityState === "hidden" });
	const node = () => ({ connect() {}, disconnect() {} });
	Object.assign(f.ctx, {
		createMediaStreamSource: node,
		createScriptProcessor() {
			const p = node();
			processors.push(p);
			return p;
		},
		createBuffer() {
			return {};
		},
		createBufferSource() {
			return { ...node(), start() {} };
		},
	});
	f.session.type = "auto";
	if (mode === "idle") {
		window.top = window;
		document.createElement = () => f.el;
		f.client.dispatch({ ...f.settings, shared: false, idleVoice: true });
	}
	const system = voiceSystem(voice.signal, () => true, f.mix, mode === "idle" ? f.prepareBackground : f.begin);
	const duplex = createDuplex(voice.signal, system);
	duplex.prepare(true);
	await duplex.start(
		{
			trace: () => (code) => codes.push(code),
			emit: (e) => events.push(e.type),
			transport: () => room,
		},
		undefined,
		restore,
	);
	await Promise.resolve();
	const stale = processors[0].onaudioprocess;
	if (mode !== "voice" && mode !== "idle") {
		f.play();
		await Promise.resolve();
		f.seek(34);
		if (mode === "paused") f.action("pause");
	}
	if (startMuted) {
		if (hardware) f.action("togglemicrophone", { isActivating: false });
		else duplex.dispatch({ type: "mute", muted: true });
	}
	f.visibility("hidden");
	const paused = () => {
		f.el.paused = true;
		f.el.dispatchEvent(new Event("pause"));
	};
	const native = () => {
		f.el.paused = false;
		f.el.dispatchEvent(new Event("play"));
		f.el.dispatchEvent(new Event("playing"));
	};
	const interrupt = () => {
		f.transition("interrupted", f.session);
		f.transition("interrupted");
		if (mode === "playing") paused();
	};
	const release = () => {
		f.transition("active", f.session);
		f.transition("running");
	};
	const close = () => {
		voice.abort();
		f.grant.abort();
	};
	return {
		...f,
		voice,
		room,
		events,
		codes,
		tap,
		stale,
		system,
		duplex,
		processors,
		native,
		paused,
		interrupt,
		release,
		close,
	};
}
