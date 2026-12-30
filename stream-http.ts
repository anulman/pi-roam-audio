import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { script } from "./mse-script.ts";
import { audio } from "./plugin.ts";
import { serve } from "./stream-worker.ts";
export function allowNative(host: FacetHost<PiRoamPrincipal>) {
	const csp = {
		"media-src": ["blob:"],
		"frame-src": ["'self'"],
	};
	contribute(host, audio.id("streams"), (self) =>
		self.contribute(Http, {
			csp,
			routes: {
				[`GET ${audio.route("stream/mse-v1.js")}`]: {
					public: true,
					handler: async () => ({
						kind: "html",
						body: script,
						headers: {
							"Content-Type": "text/javascript",
							"Cache-Control": "no-store",
							"X-Content-Type-Options": "nosniff",
							"Content-Security-Policy": "default-src 'none'; connect-src 'none'",
						},
					}),
				},
				[`GET ${audio.route("stream/frame")}`]: {
					public: true,
					handler: async () => ({
						kind: "html",
						body: "<!doctype html><title>Audio</title><body></body>",
						headers: {
							"Cache-Control": "no-store",
							"Content-Security-Policy":
								"default-src 'none'; media-src 'self' blob:; frame-ancestors 'self';worker-src 'self'",
							"X-Frame-Options": "SAMEORIGIN",
						},
					}),
				},
				[`GET ${audio.route("stream/bridge.js")}`]: {
					public: true,
					handler: async () => ({
						kind: "html",
						body: `(${serve.toString()})(self)`,
						headers: {
							"Content-Type": "text/javascript",
							"Cache-Control": "no-store",
							"Content-Security-Policy": "default-src 'none'",
						},
					}),
				},
				[`GET ${audio.route("stream/item")}/*`]: {
					public: true,
					handler: async () => ({ kind: "error", status: 410 }),
				},
			},
		}),
	);
}
