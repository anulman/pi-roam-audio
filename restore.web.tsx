import { Button } from "@earendil-works/elanor-react";
import { contribute, type FacetHost, type FacetSelf, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { PageConnection, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useMemo, useState } from "react";
import type { DeviceHub } from "./devices.ts";
import { audio } from "./plugin.ts";
import styles from "./restore.module.css";
import { type Bookmark, choose, matches, type Owner, sameIntent, save, take } from "./restore.ts";

const microphone = {
	open: "Restore with mic on.",
	muted: "Your microphone will stay muted.",
	headset: "Your microphone will stay muted until you unmute it here or on your headset.",
};

function AudioIcon({ voice }: { voice?: Bookmark["voice"] }) {
	return (
		<svg
			className={styles.icon}
			width="22"
			height="22"
			viewBox="0 0 24 24"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{!voice ? (
				<path d="M10 17V6l10-2v11M10 17a3 3 0 1 1-3-3h3m10 1a3 3 0 1 1-3-3h3" />
			) : (
				<>
					<path d="M5 10a7 7 0 0 0 11.5 5.4M12 17v4M9 21h6" />
					{voice === "open" ? (
						<path d="M16.5 15.4A7 7 0 0 0 19 10M9 10V6a3 3 0 0 1 6 0v4a3 3 0 0 1-6 0Z" />
					) : (
						<path d="M3 3l18 18M9 9v1a3 3 0 0 0 4.4 2.65M9.3 4.7A3 3 0 0 1 15 6v3.8M19 10q0 1.5-.6 2.8" />
					)}
				</>
			)}
		</svg>
	);
}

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
	function Restore({ where: { session, conversation } }: ComposerButtonProps) {
		const me = useMe();
		const person = me?.kind === "person" ? me.person : undefined;
		const connected = useRegistry(PageConnection) === "connected";
		const [, render] = useState(0);
		const queue = pending?.music ? hub.queue : undefined;
		const [notice, setNotice] = useState<{ owner: Owner; message: string }>();
		const owner = useMemo(
			() =>
				person && session && conversation !== undefined && connected
					? { person, session, conversation }
					: undefined,
			[person, session, conversation, connected],
		);
		useLayoutEffect(() => {
			if (!owner) return;
			if (pending && pending.person !== owner.person) clear();
			const refresh = () => render((v) => v + 1);
			owners.set(owner, refresh);
			if (pending && matches(pending, owner)) refresh();
			checkpoint();
			const update = () => {
				if (!pending) return;
				if (pending.voice && hub.snapshot(owner).voice === "starting") {
					pending = pending.music ? { ...pending, voice: undefined, input: undefined } : undefined;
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
					if (!pending || !matches(pending, owner)) return;
					if ([...owners.keys()].some((other) => matches(other, owner))) redraw();
					else pending = undefined;
				});
				hub.removeEventListener("change", update);
			};
		}, [owner, hub, queue]);
		if (!owner) return null;
		if (notice?.owner === owner)
			return (
				<div className={styles.card}>
					<output>{notice.message}</output>
					<Button hierarchy="tertiary" data-dismiss="" onClick={() => setNotice(undefined)}>
						Dismiss
					</Button>
				</div>
			);
		const item = pending;
		if (!item || !matches(item, owner) || [...owners.keys()].find((other) => matches(other, owner)) !== owner)
			return null;
		const { start, play } = hub.resume(
			{ session: owner.session, conversation: owner.conversation },
			item.voice,
			item.music,
			item,
		);
		const title = item.voice ? (item.music ? "Voice and Music" : "Voice") : "Music";
		return (
			<section className={styles.card} data-audio-restore="" aria-label="Restore audio">
				<AudioIcon voice={item.voice} />
				<div className={styles.copy}>
					<strong>{title}</strong>
					{item.voice && start ? (
						<span>{microphone[item.voice]}</span>
					) : (
						play && <span>Continue playback on this device.</span>
					)}
					{item.voice && !start && <span>Voice unavailable.</span>}
					{item.music && !play && <span>Music unavailable.</span>}
					{item.output && (start || play) && <span>Check your speaker if audio doesn’t start.</span>}
				</div>
				<div className={styles.actions}>
					<Button
						data-restore=""
						disabled={!start && !play}
						onClick={({ nativeEvent: e }) => {
							if (!e.isTrusted || !e.currentTarget || document.visibilityState !== "visible" || pending !== item)
								return;
							clear();
							const failed = [];
							if (item.music && !play?.(e)) failed.push("Music");
							if (item.voice && !start?.(e)) failed.push("Voice");
							if (failed.length) setNotice({ owner, message: `${failed.join(" and ")} not restored.` });
						}}
					>
						Restore
					</Button>
					<Button
						hierarchy="tertiary"
						data-dismiss=""
						onClick={() => {
							if (pending === item) clear();
						}}
					>
						Dismiss
					</Button>
				</div>
			</section>
		);
	}
	composerPart(self, { slot: "below", part: audio.id("restore"), component: Restore });
}
