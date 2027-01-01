import { VoiceBackground } from "./background.ts";
import type { OutputLease } from "./contract.web.ts";
import { isIOS } from "./devices.ts";
import { sessionInterrupted } from "./hold.ts";
import { PreparedAudio } from "./prime.ts";

export function prepareBackground(signal: AbortSignal): OutputLease | undefined {
	if (
		signal.aborted ||
		document.visibilityState !== "visible" ||
		window.top !== window ||
		navigator.userActivation?.isActive === false ||
		sessionInterrupted()
	)
		return;
	const scope = new AbortController();
	const cancel = () => scope.abort();
	signal.addEventListener("abort", cancel, { signal: scope.signal });
	if (!isIOS()) return { idle: scope.signal, cancel, attach() {}, beforeResume: () => true };
	const element = document.createElement("audio");
	const background = new VoiceBackground();
	let output: AudioContext | undefined;
	let ready = false;
	let firstClock = true;
	let onReady: (() => void) | undefined;
	const primer = new PreparedAudio(
		element,
		() => {
			if (scope.signal.aborted || !primer.take()) return cancel();
			element.removeAttribute("src");
			element.load();
			ready = true;
			onReady?.();
			onReady = undefined;
		},
		cancel,
	);
	if (scope.signal.aborted) return;
	scope.signal.addEventListener("abort", primer.dispose, { once: true });
	return {
		idle: scope.signal,
		cancel,
		attach(context) {
			output = context;
			firstClock = context.state === "suspended";
			if (firstClock)
				context.addEventListener(
					"statechange",
					() => {
						firstClock = false;
					},
					{ once: true, signal: scope.signal },
				);
		},
		beforeResume: () => true,
		background(interval, current, handback) {
			if (!output || scope.signal.aborted || interval.aborted) return;
			if (!ready) {
				onReady = () => this.background?.(interval, current, handback);
				return;
			}
			const owner = AbortSignal.any([interval, scope.signal]);
			const valid = () => current() && !navigator.mediaSession?.metadata;
			const context = output;
			const start = () => {
				if (
					owner.aborted ||
					!valid() ||
					!background.available ||
					sessionInterrupted() ||
					context.state !== "running"
				)
					return;
				handback?.();
				background.start(element, context, owner, valid);
			};
			if (firstClock && context.state === "suspended" && !sessionInterrupted()) {
				context.addEventListener("statechange", start, { once: true, signal: owner });
			} else start();
		},
	};
}
