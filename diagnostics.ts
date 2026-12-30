export const diagnosticCodes = Object.freeze([
	"audio.controls.backward",
	"audio.controls.claim.child",
	"audio.controls.claim.top",
	"audio.controls.forward",
	"audio.controls.next",
	"audio.controls.pause",
	"audio.controls.play",
	"audio.controls.previous",
	"audio.controls.release",
	"audio.controls.seek",
	"audio.controls.stale",
	"audio.controls.stop",
	"audio.prepare.abort.timeout",
	"audio.prepare.abort.denied",
	"audio.prepare.abort.failed",
	"audio.prepare.prime",
	"audio.prepare.frame-miss",
	"audio.driver.loading",
	"audio.driver.wait-running",
	"audio.driver.playing",
	"audio.driver.paused",
	"audio.driver.suspended",
	"audio.driver.ended",
	"audio.driver.error",
	"audio.driver.idle",
	"audio.driver.seek",
	"audio.driver.seeked",
	"audio.controls.unsupported",

	"audio.stream.header",
	"audio.stream.init",
	"audio.stream.frames",
	"audio.stream.append",
	"audio.stream.submitted",
	"audio.stream.filled",
	"audio.stream.preroll",
	"audio.stream.cue",
	"audio.clock.tick",
	"audio.clock.waiting",
	"audio.clock.same-buffered",
	"audio.clock.same-empty",
	"audio.clock.same-gap",
	"audio.clock.ahead-of-snapshot",
	"audio.clock.rate-zero",
	"audio.stream.unsupported",
	"audio.driver.denied",
	"audio.driver.media",
	"audio.stream.mount",
	"audio.stream.fail",
	"audio.stream.registered",
	"audio.stream.deny",
	"audio.stream.open",
	"audio.stream.seek",
	"audio.stream.serve",
	"audio.stream.release",
	"audio.abort-startup",
	"audio.attach",
	"audio.first-running",
	"audio.bind-native",
	"audio.duck",
	"audio.hide",
	"audio.hide.return",
	"audio.lease.closed",
	"audio.lease.epoch-hide",
	"audio.lease.epoch-loss",
	"audio.lease.interrupted",
	"audio.lease.running",
	"audio.lease.suspended",
	"audio.native-cut",
	"audio.native-denied.busy",
	"audio.native-denied.element",
	"audio.native-denied.graph",
	"audio.request-start",
	"audio.request-start.denied",
	"audio.request-start.timeout",
	"audio.request-start.canceled",
	"audio.start.invoke",
	"audio.start.playing",
	"audio.start.resolved",
	"audio.start.waiting",
	"audio.start.stalled",
	"audio.start.empty",
	"audio.start.gap",
	"audio.start.covered",
	"audio.start.canplay",
	"audio.start.no-data",
	"audio.start.current-only",
	"audio.start.future-data",
	"audio.start.native-paused",
	"audio.start.seeking",
	"audio.start.played-range",
	"audio.revoke",
	"audio.rise",
	"audio.track-loss",
	"audio.use-prepared",
	"audio.use-prepared.denied",
] as const);
type Code = (typeof diagnosticCodes)[number];
const known = new Set<string>(diagnosticCodes);
export function isDiagnosticCode(value: unknown): value is Code {
	return typeof value === "string" && known.has(value);
}
type Sink = (code: Code) => void;
let active: { sink: Sink; signal: AbortSignal } | undefined;
export function bindDiagnosticSink(sink: Sink, signal: AbortSignal) {
	if (active || signal.aborted) return false;
	const subscription = { sink, signal };
	signal.addEventListener(
		"abort",
		() => {
			if (active === subscription) active = undefined;
		},
		{ once: true },
	);
	active = subscription;
	return true;
}
function deliver(subscription: typeof active, code: Code) {
	if (!subscription || active !== subscription || subscription.signal.aborted || !isDiagnosticCode(code)) return;
	try {
		subscription.sink(code);
	} catch {}
}
export function diagnosticsActive() {
	return !!active && !active.signal.aborted;
}
export function diag(code: Code) {
	deliver(active, code);
}
export function captureDiagnostics(): Sink {
	const subscription = active;
	return (code) => deliver(subscription, code);
}
