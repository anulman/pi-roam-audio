import { str } from "@earendil-works/pi-roam/v1";
import { PageConnection, plugin, slotOf, useHeld, useHost, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { AudioClients, AudioProviders } from "./contract.web.ts";
import type { Selection } from "./routes.ts";
import { type Source, Sources } from "./sources.ts";

const approval = plugin("anulman.audio").pageSlot<string>("pair", {
	initial: "",
	stored: { version: 1, schema: str({ max: 2048 }) },
});

type Read = (token: object | undefined) => Map<string, object> | undefined;
export function controls(outputs: Read, inputs: Read, select: (selection: Selection | undefined) => void) {
	function usePairs() {
		const host = useHost();
		const me = useMe();
		const person = me?.kind === "person" ? me.person : undefined;
		const slot = useMemo(() => slotOf(host, approval, person), [host, person]);
		const loaded = useSyncExternalStore(slot.subscribe, slot.ready);
		const saved = useSyncExternalStore(slot.subscribe, slot.read);
		const providers = outputs(useRegistry(AudioProviders)),
			clients = inputs(useRegistry(AudioClients));
		const connected = useRegistry(PageConnection) === "connected";
		const ids = [...new Set([...(providers?.keys() ?? []), ...(clients?.keys() ?? [])])];
		const proof = useHeld(
			Sources,
			connected && person && ids.length && ids.length <= 32 ? { ids: ids.join(",") } : undefined,
			["eligible"],
		);
		const eligible = proof.kind === "ready" ? proof.held.data.eligible : [];
		const pairs = [];
		for (const from of eligible) {
			if (!providers?.has(from.id)) continue;
			for (const to of eligible) {
				if (from.id === to.id || !clients?.has(to.id)) continue;
				const fingerprint = (s: Source) => `${s.id}:${s.url}@${s.commit}`;
				pairs.push({ from, to, value: `${fingerprint(from)} ${fingerprint(to)}` });
			}
		}
		const active = person && connected && loaded ? pairs.find((pair) => pair.value === saved) : undefined;
		return { host, pairs, slot, loaded, saved, active, person };
	}
	function Hold() {
		const { host, slot, active } = usePairs();
		const provider = active?.from.id,
			client = active?.to.id,
			value = active?.value;
		useLayoutEffect(() => {
			if (!provider || !client || !value) return;
			const allowed = () =>
				slot.ready() && slot.read() === value && host.usableRegistry(PageConnection)?.value === "connected";
			select({ provider, client, allowed });
			const unsubscribe = slot.subscribe(() => {
				if (!allowed()) select(undefined);
			});
			return () => {
				unsubscribe();
				select(undefined);
			};
		}, [provider, client, value, slot, host, select]);
		return null;
	}
	function Icon() {
		return (
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				width="18"
				height="18"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
			>
				<path d="M4 9v6m4-10v14m4-17v20m4-16v12m4-9v6" />
			</svg>
		);
	}
	function Settings() {
		const { pairs, slot, loaded, saved, active, person } = usePairs();
		const label = (source: Source) => (
			<code style={{ overflowWrap: "anywhere" }}>
				{source.url.slice(8)}@{source.commit}
			</code>
		);
		return (
			<section style={{ padding: 16 }}>
				<h3>Shared playback</h3>
				<p>
					Allow one client to play through one provider in this browser for your account. Only approve revisions
					you trust. This does not start playback or grant library access.
				</p>
				{saved && (
					<button type="button" data-audio-revoke="" onClick={() => slot.remove()}>
						Revoke approval
					</button>
				)}
				{!pairs.length && <p>Waiting for a provider and client installed by exact HTTPS commit.</p>}
				{pairs.map(({ from, to, value }) => (
					<div key={value} style={{ marginBlock: 16 }}>
						<div>Provider: {label(from)}</div>
						<div>Client: {label(to)}</div>
						{active?.value === value ? (
							<strong>Approved</strong>
						) : (
							<button
								type="button"
								disabled={!loaded || !person}
								data-audio-approve={`${from.id}:${to.id}`}
								onClick={(event) => {
									if (event.nativeEvent.isTrusted) slot.set(value);
								}}
							>
								{saved ? "Replace approval" : "Approve pair"}
							</button>
						)}
					</div>
				))}
			</section>
		);
	}
	return { Hold, Settings, Icon };
}
