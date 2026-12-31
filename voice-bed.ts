import { VoiceBackground } from "./background.ts";
import type { OutputLease } from "./contract.web.ts";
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
	const element = document.createElement("audio");
	const scope = new AbortController();
	const background = new VoiceBackground();
	let output: AudioContext | undefined;
	let ready = false;
	const cancel = () => scope.abort();
	const primer = new PreparedAudio(
		element,
		() => {
			if (scope.signal.aborted || !primer.take()) return cancel();
			element.removeAttribute("src");
			element.load();
			ready = true;
		},
		cancel,
	);
	if (scope.signal.aborted) return;
	scope.signal.addEventListener("abort", primer.dispose, { once: true });
	signal.addEventListener("abort", cancel, { signal: scope.signal });
	return {
		idle: scope.signal,
		cancel,
		attach(context) {
			output = context;
		},
		beforeResume: () => true,
		background(interval, current, handback) {
			if (!output || !ready || scope.signal.aborted) return;
			const owner = AbortSignal.any([interval, scope.signal]);
			if (document.visibilityState !== "hidden") {
				if (
					document.visibilityState === "visible" ||
					!handback ||
					owner.aborted ||
					!current() ||
					!background.available ||
					output.state !== "running" ||
					sessionInterrupted()
				)
					return;
				handback();
			}
			background.start(element, output, owner, current);
		},
	};
}
