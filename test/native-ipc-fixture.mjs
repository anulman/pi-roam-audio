import { serve } from "../stream-worker.ts";

export const page = 262144;
const base = "https://host.invalid/x/anulman.audio/stream/";
export const key = `item/${crypto.randomUUID()}`;
export function scope(onOpen, owner = "frame") {
	const events = {};
	const previous = globalThis.location;
	globalThis.location = new URL("bridge.js", base);
	try {
		serve({
			clients: {
				async get(id) {
					return id === "frame" ? { url: base + owner, postMessage: onOpen } : undefined;
				},
			},
			addEventListener(event, f) {
				events[event] = f;
			},
		});
	} finally {
		globalThis.location = previous;
	}
	return ({ path = key, range, method = "GET", destination = "audio", clientId = "frame", signal } = {}) => {
		const request = new Request(base + path, { method, headers: range ? { Range: range } : {}, signal });
		Object.defineProperty(request, "destination", { value: destination });
		let response;
		events.fetch({
			clientId,
			request,
			respondWith(r) {
				response = r;
			},
		});
		return response;
	};
}
