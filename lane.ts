/** Internal finite playback lane. Callers own lifetime, timing admission and the decoded size limit. */
export function playbackLane(context: AudioContext, buffer: AudioBuffer) {
	const gain = context.createGain();
	gain.connect(context.destination);
	let pcm: AudioBuffer | undefined = buffer;
	let source: AudioBufferSourceNode | undefined;
	function laneCut() {
		const node = source;
		if (!node) return;
		source = undefined;
		node.onended = null;
		try {
			node.disconnect();
		} catch {}
		try {
			node.stop();
		} catch {}
	}
	function laneDispose(keepGain = false) {
		laneCut();
		pcm = undefined;
		if (keepGain) return;
		try {
			gain.disconnect();
		} catch {}
	}
	function laneGain(value: number, time: number, smoothing = 0) {
		if (!pcm || !Number.isFinite(value) || value < 0 || value > 1 || !Number.isFinite(time) || time < 0) return false;
		try {
			if (smoothing > 0) gain.gain.setTargetAtTime(value, time, smoothing);
			else gain.gain.setValueAtTime(value, time);
			return true;
		} catch {
			return false;
		}
	}
	function laneStart(at: number, offset: number, ended: () => void, until?: number) {
		if (
			!pcm ||
			source ||
			context.state !== "running" ||
			!Number.isFinite(at) ||
			at < 0 ||
			!Number.isFinite(offset) ||
			offset < 0 ||
			offset >= pcm.duration
		)
			return false;
		try {
			const node = context.createBufferSource();
			source = node;
			node.buffer = pcm;
			node.connect(gain);
			node.onended = () => {
				if (source !== node) return;
				source = undefined;
				node.onended = null;
				try {
					node.disconnect();
				} catch {}
				ended();
			};
			node.start(at, offset);
			if (until !== undefined) node.stop(until);
			return true;
		} catch {
			laneCut();
			return false;
		}
	}
	return { gainNode: () => gain, laneStart, laneGain, laneCut, laneDispose };
}
