export function supportedRate(rate: number) {
	return Number.isFinite(rate) && rate >= 0.5 && rate <= 2;
}
const horizon = 0.65;
export function estimate(at: number, end: number, elapsed: number, rate: number) {
	if (!supportedRate(rate)) return at;
	return Math.max(at, Math.min(end, at + Math.min(horizon, elapsed) * rate));
}
export function refillDelay(at: number, now: number, target: number, rate: number) {
	if (!supportedRate(rate) || target - at > horizon * rate) return;
	return Math.max(8, ((target - now) * 1000) / rate);
}
