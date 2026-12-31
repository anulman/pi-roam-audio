export const diagnosticCodes = Object.freeze([
	"audio.wake.startstreaming",
	"audio.mms.startstreaming",
	"audio.mms.endstreaming",
	"audio.wake.cue",
	"audio.wake.timeupdate",
	"audio.wake.waiting",
	"audio.wake.seeked",
	"audio.wake.playing",
	"audio.pump.run",
	"audio.pump.busy",
	"audio.pump.full",
	"audio.pump.paused",
	"audio.pump.seek",
	"audio.pump.aborted",
	"audio.pump.failed",
	"audio.pump.ended",
	"audio.pump.queued",
	"audio.segment.need",
	"audio.segment.ready",
	"audio.decode.pull",
	"audio.decode.queued",
	"audio.decode.read",
	"audio.decode.reuse",
	"audio.decode.cache",
	"audio.decode.miss",
	"audio.read.current",
	"audio.read.current-ok",
	"audio.read.current-abort",
	"audio.read.current-failed",
	"audio.read.prefetch",
	"audio.read.prefetch-ok",
	"audio.read.prefetch-abort",
	"audio.read.prefetch-failed",
	"audio.read.warm",
	"audio.read.warm-ok",
	"audio.read.warm-abort",
	"audio.read.warm-failed",
	"audio.append.request",
	"audio.append.done",
	"audio.append.failed",
	"audio.append.aborted",
	"audio.append.quota",
	"audio.append.superseded",
	"audio.cover.gap",
	"audio.cover.empty",
	"audio.cover.covered",
	"audio.cover.current",
	"audio.cover.no-data",
	"audio.after.cue",
	"audio.after.full",
	"audio.after.need",
	"audio.cover.future",
	"audio.pending.segment",
	"audio.pending.append",
	"audio.pending.prefetch",
	"audio.pending.current",
	"audio.pending.warm",
	"audio.more.append",
	"audio.more.read",
	"audio.more.progress",
	"audio.after.wait",
	"audio.after.submitted",
	"audio.after.advanced",
	"audio.after.stayed",
	"audio.slot.promoted",
	"audio.slot.waiting",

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
	"audio.background.start",
	"audio.background.playing",
	"audio.background.denied",
	"audio.background.stop",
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
	"audio.stream.page",
	"audio.stream.page-managed",
	"audio.stream.worker-start",
	"audio.stream.worker-ack",
	"audio.stream.worker-head",
	"audio.stream.seek",
	"audio.stream.serve",
	"audio.stream.release",
	"audio.abort-startup",
	"audio.attach",
	"audio.first-running",
	"audio.bind-native",
	"audio.duck",
	"audio.hold.unavailable",
	"audio.hold.renderer",
	"audio.hold.accepted",
	"audio.hold.rejected",
	"audio.hide",
	"audio.hide.return",
	"audio.lease.closed",
	"audio.lease.epoch-hide",
	"audio.lease.epoch-loss",
	"audio.lease.interrupted",
	"audio.handoff.lost",
	"audio.handoff.ineligible",
	"audio.handoff.held",
	"audio.handoff.wait-clock",
	"audio.handoff.continued",
	"audio.handoff.rejected",
	"audio.handoff.paused",

	"audio.context.change",
	"audio.session.active",
	"audio.session.inactive",
	"audio.session.interrupted",
	"audio.session.unknown",
	"audio.session.duplex",
	"audio.session.playback",
	"audio.session.other",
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
let active: { sink: Sink; signal: AbortSignal; seen: Map<Code, number>; pending: Set<Pending> } | undefined;
export function bindDiagnosticSink(sink: Sink, signal: AbortSignal) {
	if (active || signal.aborted) return false;
	const subscription = { sink, signal, seen: new Map<Code, number>(), pending: new Set<Pending>() };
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
export function diagnosticScope() {
	return active?.signal;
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

export function refill(code: Code, repeat?: Code) {
	const target = active;
	if (!target || target.signal.aborted) return;
	const now = performance.now();
	const last = target.seen.get(code);
	const interval =
		code.startsWith("audio.after.") ||
		code.startsWith("audio.pending.") ||
		code.startsWith("audio.cover.") ||
		code === "audio.more.progress"
			? 30_000
			: 180_000;
	if (last === undefined || now - last >= interval) {
		target.seen.set(code, now);
		deliver(target, code);
	} else if (repeat && now - (target.seen.get(repeat) ?? -Infinity) >= 30_000) {
		target.seen.set(repeat, now);
		deliver(target, repeat);
	}
}

type Pending = { stage: Extract<Code, `audio.pending.${string}`>; signal: AbortSignal };
export function beginRefill(stage: Pending["stage"], signal: AbortSignal) {
	const capture = active;
	if (!capture || capture.signal.aborted) return;
	for (const prior of capture.pending) if (prior.signal.aborted) capture.pending.delete(prior);
	const op = { stage, signal };
	capture.pending.add(op);
	return (code?: Code, repeat?: Code) => {
		capture.pending.delete(op);
		if (code && capture === active) refill(code, repeat);
	};
}
export function samplePending() {
	if (!active) return;
	for (const op of active.pending) if (!op.signal.aborted) refill(op.stage);
}
