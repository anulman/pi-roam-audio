import type { Command, Report } from "./device-chat.ts";
import type { DeviceAction, DevicePort, DeviceScope, DeviceStatus } from "./device-contract.ts";

type Tap = (event: Event) => Promise<DeviceStatus>;
export type Card = {
	id: string;
	scope: DeviceScope;
	cmd: Command["cmd"];
	valid: () => boolean;
	target?: string;
	offers: Map<string, Tap>;
};
export function deviceRequests(port: DevicePort, scope: DeviceScope, valid: () => boolean) {
	let latest: string | undefined;
	const handles = new Map<string, string>();
	return async (id: string, { cmd, handle }: Command): Promise<{ card?: Card; report: Report }> => {
		latest = id;
		const target = handle ? handles.get(handle) : undefined;
		if (handle && !target) return { report: { status: "stale" } };
		if (cmd === "list" || cmd === "input" || cmd === "output") {
			const status = await port.refresh();
			if (status !== "ok" && status !== "hidden")
				return { report: { status: status === "requested" ? "failed" : status } };
		}
		if (latest !== id || !valid()) return { report: { status: "stale" } };
		const snap = port.snapshot(scope);
		if (target && !snap.devices.some((row) => row.handle === target && row.kind === cmd))
			return { report: { status: "stale" } };
		const offers = new Map<string, Tap>();
		function remember(action: DeviceAction, row?: string) {
			const run = port.offer(action, scope, row);
			if (run) offers.set(row ?? action, run);
		}
		if (cmd === "list" || cmd === "input" || cmd === "output") {
			for (const row of snap.devices)
				if ((cmd === "list" || cmd === row.kind) && (!target || target === row.handle))
					remember(row.kind, row.handle);
			if (cmd !== "input" && !target) remember("picker");
		} else if (cmd !== "setup") remember(cmd);
		const card = { id, scope, valid: () => latest === id && valid(), cmd, target, offers };
		const report: Report = { status: "gesture", route: snap.route, voice: snap.voice };
		if (cmd === "list") {
			handles.clear();

			report.status = snap.status === "hidden" ? "hidden" : "ready";
			report.devices = snap.devices.slice(0, 64).map((row) => {
				const handle = crypto.randomUUID();
				handles.set(handle, row.handle);
				return {
					handle,
					kind: row.kind,
					label: row.label,
					requested: row.requested,
					active: row.active,
					selectable: row.selectable,
				};
			});
		} else if (cmd !== "setup" && !offers.size)
			report.status =
				(cmd === "input" || cmd === "start-voice") && snap.voice !== "stopped" && snap.voice !== "unavailable"
					? "busy"
					: snap.status === "hidden"
						? "hidden"
						: "unavailable";
		return { card, report };
	};
}
