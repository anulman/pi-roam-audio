import { systemPaused } from "./hold.ts";
import { offerPlayback } from "./mixer.ts";
import type { PlaybackClient, PlaybackLease } from "./mixer.web.ts";

function permission(client: PlaybackClient) {
	try {
		const signal = client.permission();
		if (signal instanceof AbortSignal && !signal.aborted) return signal;
	} catch {}
}
export function createPlaybackParticipants(read: () => readonly PlaybackClient[]) {
	let disposed = false;
	let current: { changed: () => void; cancel: () => void } | undefined;
	function begin() {
		if (
			disposed ||
			current ||
			document.visibilityState !== "visible" ||
			navigator.userActivation?.isActive !== true ||
			systemPaused()
		)
			return;
		const entries = new Map<PlaybackClient, { grant: AbortSignal; lease?: PlaybackLease }>();
		const pending = new AbortController();
		const deadline = performance.now() + 10000;
		function remove(client: PlaybackClient) {
			const entry = entries.get(client);
			entries.delete(client);
			entry?.lease?.revoke();
			if (!entries.size) cancel();
		}
		function cancel() {
			if (current !== attempt) return;
			current = undefined;
			pending.abort();
			for (const client of entries.keys()) remove(client);
		}
		function changed() {
			const allowed = read();
			for (const [client, entry] of entries)
				if (!allowed.includes(client) || permission(client) !== entry.grant) remove(client);
		}
		const attempt = { cancel, changed };
		current = attempt;
		for (const client of read().slice(0, 4)) {
			const grant = permission(client);
			if (grant) entries.set(client, { grant });
		}
		if (!entries.size || current !== attempt) {
			cancel();
			return;
		}
		const timer = setTimeout(cancel, 10000);
		pending.signal.addEventListener("abort", () => clearTimeout(timer));
		document.addEventListener("visibilitychange", cancel, { signal: pending.signal });
		window.addEventListener("pagehide", cancel, { signal: pending.signal });
		return {
			cancel,
			attach(context: AudioContext) {
				if (current !== attempt || pending.signal.aborted) return;
				pending.abort();
				if (performance.now() >= deadline || document.visibilityState !== "visible" || systemPaused())
					return cancel();
				changed();
				for (const [client, entry] of entries) {
					if (current !== attempt) return;
					if (permission(client) !== entry.grant) {
						remove(client);
						continue;
					}
					const lease = offerPlayback(context, entry.grant, (output) => {
						entries.delete(client);
						if (!entries.size) cancel();
						try {
							client.closed(output);
						} catch {}
					});
					if (!lease) {
						remove(client);
						continue;
					}
					entry.lease = lease;
					try {
						client.ready(lease);
					} catch {
						lease.revoke();
					}
				}
			},
		};
	}
	return {
		begin,
		changed: () => current?.changed(),
		dispose() {
			disposed = true;
			current?.cancel();
		},
	};
}
