import { contribute, type FacetHost, type FacetSelf, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { PageConnection, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useState } from "react";
import type { DeviceHub } from "./devices.ts";
import { audio } from "./plugin.ts";
import { choose, matches, type Owner, sameIntent, save, take } from "./restore.ts";

export function installRestore(
	host: FacetHost<PiRoamPrincipal>,
	self: FacetSelf,
	hub: DeviceHub,
	currentPerson: () => string | undefined,
) {
	let pending: ReturnType<typeof take>;
	const owners = new Map<Owner, () => void>();
	const redraw = () => {
		for (const notify of owners.values()) notify();
	};
	const clear = () => {
		if (!pending) return;
		pending = undefined;
		redraw();
	};
	let last: typeof pending;
	let closed = true;
	const checkpoint = (departing = false) => {
		if (closed) return;
		const active = hub.activeVoice();
		const person = currentPerson();
		const scopes = active && person ? [{ ...active, person }] : owners.keys();
		const item = choose(scopes, (owner) => hub.checkpoint(owner));
		if (!departing && sameIntent(last, item)) return;
		last = item;
		save(item, departing);
	};
	let source: DeviceHub["queue"];
	let unsubscribe: (() => void) | undefined;
	const changed = () => {
		if (source !== hub.queue) {
			unsubscribe?.();
			source = hub.queue;
			unsubscribe = source?.subscribe(() => checkpoint());
		}
		checkpoint();
	};
	const leave = (e: PageTransitionEvent) => {
		if (e.persisted) return;
		checkpoint(true);
		closed = true;
	};
	contribute(host, audio.id("refresh-intent"), (life) => {
		life.open(
			async () => {
				pending = take();
				closed = false;
				hub.addEventListener("reset", clear);
				hub.addEventListener("change", changed);
				window.addEventListener("pagehide", leave, true);
				changed();
				return leave;
			},
			() => {
				hub.removeEventListener("reset", clear);
				hub.removeEventListener("change", changed);
				window.removeEventListener("pagehide", leave, true);
				unsubscribe?.();
				source = undefined;
				pending = last = undefined;
				if (!closed) save(undefined);
				closed = true;
			},
		);
	});
	const button = { minHeight: 44, padding: "6px 14px", borderRadius: 10, font: "inherit", cursor: "pointer" };
	function Restore({ where: { session, conversation } }: ComposerButtonProps) {
		const me = useMe();
		const person = me?.kind === "person" ? me.person : undefined;
		const connected = useRegistry(PageConnection) === "connected";
		const [, render] = useState(0);
		const queue = pending?.music ? hub.queue : undefined;
		const [notice, setNotice] = useState("");
		useLayoutEffect(() => {
			if (!person || !session || conversation === undefined || !connected) return;
			const owner = { person, session, conversation };
			if (pending && pending.person !== person) clear();
			const refresh = () => render((v) => v + 1);
			owners.set(owner, refresh);
			checkpoint();
			const update = () => {
				if (!pending) return;
				if (pending.voice && hub.snapshot(owner).voice === "starting") {
					pending = pending.music ? { ...pending, voice: undefined } : undefined;
					redraw();
				} else if (matches(pending, owner)) refresh();
			};
			const unsubscribe = queue?.subscribe(update);
			hub.addEventListener("change", update);
			return () => {
				unsubscribe?.();
				owners.delete(owner);
				queueMicrotask(() => {
					checkpoint();
					if (pending && matches(pending, owner) && ![...owners.keys()].some((other) => matches(other, owner)))
						pending = undefined;
				});
				hub.removeEventListener("change", update);
			};
		}, [session, conversation, person, connected, hub, queue]);
		if (notice)
			return (
				<output>
					{notice}{" "}
					<button style={button} type="button" onClick={() => setNotice("")}>
						Dismiss
					</button>
				</output>
			);
		const item = pending;
		if (
			!connected ||
			!item ||
			item.person !== person ||
			item.session !== session ||
			item.conversation !== conversation
		)
			return null;
		const { start, play } = hub.resume(item, item.voice, item.music);
		const label = [
			item.voice ? `Voice (${item.voice === "muted" ? "muted" : "mic on"}${start ? "" : ", unavailable"})` : "",
			item.music ? `Music${play ? "" : " (unavailable)"}` : "",
		]
			.filter(Boolean)
			.join(" and ");

		return (
			<div data-audio-restore="" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
				<span style={{ flexBasis: "100%" }}>{label}</span>
				<button
					type="button"
					style={button}
					data-restore=""
					disabled={!start && !play}
					onClick={({ nativeEvent: e }) => {
						if (!e.isTrusted || !e.currentTarget || document.visibilityState !== "visible" || pending !== item)
							return;
						clear();
						const failed = [];
						if (item.music && !play?.(e)) failed.push("Music");
						if (item.voice && !start?.(e)) failed.push("Voice");
						if (failed.length) setNotice(`${failed.join(" and ")} not restored.`);
					}}
				>
					Restore
				</button>
				<button style={button} type="button" data-dismiss="" onClick={clear}>
					Dismiss
				</button>
			</div>
		);
	}
	composerPart(self, { slot: "below", part: audio.id("restore"), component: Restore });
}
