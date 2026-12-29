import { DeviceHub } from "../devices.ts";
export const scope = { session: "test", conversation: "first" };
export const mic = {
	deviceId: "private-input",
	kind: "audioinput",
	groupId: "private-group",
	label: "Studio microphone",
};
export const speaker = { deviceId: "private-sink", kind: "audiooutput", groupId: "private-group", label: "Headphones" };
export function setup() {
	const calls = [];
	const mediaDevices = Object.assign(new EventTarget(), {
		async enumerateDevices() {
			calls.push("list");
			return [mic, speaker];
		},
	});
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		value: { mediaDevices, userActivation: { isActive: true } },
	});
	const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
	Object.assign(globalThis, {
		document,
		window: Object.assign(new EventTarget(), {
			navigator,
			origin: "https://example.org",
			isSecureContext: true,
			document,
		}),
	});
	document.defaultView = window;
	const el = {
		ownerDocument: document,
		paused: false,
		async setSinkId(id) {
			calls.push(id);
		},
		webkitShowPlaybackTargetPicker() {
			calls.push("picker");
		},
	};
	const target = { element: el, shared: false, key: {}, current: () => true };
	const hub = new DeviceHub();
	hub.enable();
	const grant = new AbortController();
	const voice = hub.provider(grant.signal, () => true);
	let phase = "stopped";
	const adapter = {
		scope,
		phase: () => phase,
		canStart: () => true,
		canSelect: () => true,
		start() {
			calls.push("start");
			return true;
		},
		select(id) {
			calls.push(id);
			return true;
		},
	};
	voice.attachVoice(adapter, grant.signal);
	return {
		hub,
		el,
		target,
		voice,
		adapter,
		grant,
		calls,
		mediaDevices,
		phase(p) {
			phase = p;
			voice.changed(scope);
		},
	};
}
