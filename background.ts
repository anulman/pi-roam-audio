import { isIOS } from "./devices.ts";
import { diag } from "./diagnostics.ts";
import { session } from "./request.ts";

function silence() {
	const frames = new Uint8Array(2500 * 96);
	for (let i = 0; i < frames.length; i += 96) frames.set([255, 251, 20, 192], i);
	return new Blob([frames], { type: "audio/mpeg" });
}

export class VoiceBackground {
	#end?: () => boolean;
	#disabled = false;
	get active() {
		return !!this.#end;
	}
	get available() {
		return !this.#disabled && !this.#end;
	}
	stop() {
		return this.#end?.() ?? false;
	}
	disable = () => {
		this.#disabled = true;
		this.stop();
	};
	start(
		element: HTMLAudioElement,
		context: AudioContext,
		owner: AbortSignal,
		current: () => boolean,
		onPlaying?: (life: AbortSignal, playing: () => boolean) => void,
	) {
		const route = session();
		const valid = () =>
			!owner.aborted &&
			current() &&
			context.state === "running" &&
			session() === route &&
			(route?.state === undefined || route.state === "active");
		if (
			!isIOS() ||
			this.#disabled ||
			this.#end ||
			!valid() ||
			element.srcObject ||
			element.src ||
			!element.paused ||
			element.muted ||
			element.loop
		)
			return;
		const life = new AbortController();
		const { signal } = life;
		const url = URL.createObjectURL(silence());
		const media = element.ownerDocument.defaultView?.navigator.mediaSession;
		let confirmed = false;
		const stop = () => {
			if (signal.aborted) return false;
			this.#end = undefined;
			life.abort();
			let paused = false;
			if (element.src === url) {
				const playing = confirmed && !element.paused && !element.ended && media?.playbackState === "playing";
				element.loop = false;
				element.pause();
				paused = playing && element.paused && media?.playbackState === "paused";
				element.removeAttribute("src");
				element.load();
			}
			URL.revokeObjectURL(url);
			diag("audio.background.stop");
			return paused;
		};
		const intact = () =>
			!signal.aborted &&
			valid() &&
			element.src === url &&
			element.loop &&
			!element.paused &&
			!element.ended &&
			!element.muted &&
			!element.error &&
			element.volume !== 0;
		const check = () => {
			if (!intact()) this.disable();
		};
		const denied = () => {
			if (!signal.aborted) {
				diag("audio.background.denied");
				this.disable();
			}
		};
		this.#end = stop;
		owner.addEventListener("abort", stop, { signal });
		context.addEventListener("statechange", check, { signal });
		route?.addEventListener?.("statechange", check, { signal });
		for (const event of ["pause", "ended", "volumechange", "error", "timeupdate"])
			element.addEventListener(event, check, { signal });
		try {
			element.src = url;
			element.loop = true;
			diag("audio.background.start");
			void element.play().then(() => {
				if (signal.aborted) return;
				check();
				if (!signal.aborted) {
					confirmed = true;
					diag("audio.background.playing");
					onPlaying?.(
						signal,
						() =>
							intact() &&
							element.playbackRate !== 0 &&
							element.readyState >= 2 &&
							element.ownerDocument.defaultView?.navigator.mediaSession === media &&
							media?.playbackState !== "paused",
					);
				}
			}, denied);
			return true;
		} catch {
			denied();
		}
	}
}
