import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { PageConnection, useAction, useHeld, useHost, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import {
	type ComposerButtonProps,
	composerPart,
	type ItemCall,
	toolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { DEVICE_TOOL, DeviceReceiver } from "./device-chat.ts";
import { type Card, deviceRequests } from "./device-chat-model.ts";
import type { DevicePort, DeviceStatus } from "./device-contract.ts";
import { audio } from "./plugin.ts";

const outcome: Record<DeviceStatus, string> = {
	ok: "Devices refreshed.",
	hidden: "Some names are hidden by your browser.",
	failed: "Audio request failed.",
	denied: "The browser denied access.",
	unsupported: "Not supported in this browser.",
	gesture: "Tap to continue.",
	unavailable: "Not available on this page.",
	requested: "Requested. Check your device for the result.",
	stale: "This choice expired. Ask again.",
	busy: "Already in use.",
};
function Panel({ card, port }: { card: Card; port: DevicePort }) {
	const [, render] = useState(0),
		[message, setMessage] = useState("");
	const busy = useRef(false);
	const [staged, stage] = useState(false);
	const [opened, open] = useState(card.cmd !== "setup");
	useLayoutEffect(() => {
		const changed = () => render((v) => v + 1);
		port.addEventListener("change", changed);
		return () => port.removeEventListener("change", changed);
	}, [port]);
	const snap = port.snapshot(card.scope);
	function button(title: string, tap?: (event: Event) => Promise<DeviceStatus>, input = false) {
		async function click(e: MouseEvent<HTMLButtonElement>) {
			if (
				!tap ||
				busy.current ||
				!e.nativeEvent.isTrusted ||
				document.visibilityState !== "visible" ||
				!card.valid()
			)
				return;
			if (card.cmd === "play" || card.cmd === "start-voice") {
				if (!card.offers.delete(card.cmd)) return;
			}
			busy.current = true;
			setMessage("Working…");
			try {
				const result = await tap(e.nativeEvent);
				if (card.valid()) {
					if (input && result === "requested") stage(true);
					setMessage(
						input && result === "requested"
							? "Microphone preference set for the next Voice start."
							: outcome[result],
					);
					if (card.cmd === "setup") open(true);
				}
			} catch {
				setMessage(outcome.failed);
			} finally {
				busy.current = false;
			}
		}
		return (
			<button
				type="button"
				disabled={!tap}
				onClick={click}
				style={{
					borderRadius: 10,
					minHeight: 44,
					padding: "6px 12px",
					background: "color-mix(in srgb, currentColor 8%, transparent)",
					color: "inherit",
					border: "1px solid color-mix(in srgb, currentColor 16%, transparent)",
					font: "inherit",
					opacity: tap ? 1 : 0.6,
					overflowWrap: "anywhere",
					cursor: tap ? "pointer" : "default",
				}}
			>
				{title}
			</button>
		);
	}
	const { cmd, offers, target } = card;
	const pick = cmd === "setup" || cmd === "list" || cmd === "input" || cmd === "output";
	const inputs = pick && cmd !== "output",
		outputs = pick && cmd !== "input";
	const setup = cmd === "setup";
	const refresh = () => port.refresh();
	const picker = setup ? port.offer("picker", card.scope) : offers.get("picker");
	const start = setup || staged ? port.offer("start-voice", card.scope) : offers.get("start-voice");
	const play = offers.get("play");
	return (
		<section
			aria-label="Audio devices"
			style={{
				display: "grid",
				gap: 8,
				border: "1px solid color-mix(in srgb, currentColor 20%, transparent)",
				padding: 12,
				borderRadius: 14,
				width: "100%",
				maxWidth: 420,
				minWidth: 0,
				boxSizing: "border-box",
			}}
		>
			<strong>Audio · {cmd === "input" ? "Microphone" : cmd === "output" ? "Speaker" : "This browser"}</strong>
			{!opened ? (
				<>
					{button("Set up audio", refresh)}
					<small>Find devices without turning on the microphone.</small>
				</>
			) : (
				<>
					{pick && (
						<>
							{snap.status === "hidden" && <small>{outcome.hidden}</small>}
							{(["input", "output"] as const).map((kind) => {
								if (kind === "input" ? !inputs : !outputs) return null;
								const rows = snap.devices.filter(
									(row) => row.kind === kind && (staged || !target || target === row.handle),
								);
								return (
									<div key={kind} style={{ display: "grid", gap: 5, minWidth: 0 }}>
										<small>
											{kind === "input"
												? `Microphones · Voice ${snap.voice}`
												: `Speakers · ${snap.route === "shared" ? "Shared audio" : snap.route === "direct" ? "Direct playback" : "No player"}`}
										</small>
										{rows.map((row) => (
											<div key={row.handle} style={{ display: "grid", minWidth: 0 }}>
												{button(
													row.label + (row.active ? " · Active" : row.requested ? " · Requested" : ""),
													row.selectable
														? setup || (kind === "input" && staged)
															? port.offer(kind, card.scope, row.handle)
															: offers.get(row.handle)
														: undefined,
													kind === "input",
												)}
											</div>
										))}
										{!rows.length && (
											<small>{target ? "Choice expired. Ask again." : "No devices visible."}</small>
										)}
										{kind === "output" && !snap.canSelectOutput && (
											<small>
												{snap.route === "shared"
													? "Use system audio controls for shared audio."
													: "Speaker selection requires compatible direct playback."}
											</small>
										)}
										{kind === "input" && snap.canSelectInput && rows.length > 0 && (
											<small>Choose before starting Voice.</small>
										)}
									</div>
								);
							})}
						</>
					)}
					{(cmd === "picker" || picker) &&
						button("System playback destinations", snap.canPick ? picker : undefined)}
					{(cmd === "start-voice" || start) &&
						button("Start Voice with microphone", snap.canStartVoice ? start : undefined)}
					{cmd === "play" && button("Play", snap.canPlay ? play : undefined)}
					{!setup && !offers.size && !message && (
						<small>{cmd === "start-voice" ? `Voice: ${snap.voice}. ` : ""}No action available here.</small>
					)}
					{setup && button("Refresh devices", refresh)}
				</>
			)}
			<output>{message}</output>
		</section>
	);
}
export function installDeviceChat(self: FacetSelf, port: DevicePort) {
	const events = new EventTarget();
	let current: Card | undefined;
	const read = () => current;
	function publish(card?: Card) {
		current = card ? { ...card, valid: () => current?.id === card.id && card.valid() } : undefined;
		events.dispatchEvent(new Event("change"));
	}
	function subscribe(change: () => void) {
		events.addEventListener("change", change);
		return () => events.removeEventListener("change", change);
	}
	function Item({ call }: { call: ItemCall }) {
		const card = useSyncExternalStore(subscribe, read);
		const item = call.subject ?? call.details;
		const info = item && typeof item === "object" && !Array.isArray(item) ? item : undefined;
		if (!card || card.scope.session !== call.session || info?.card !== card.id || !card.valid())
			return (
				<small>
					Audio ·{" "}
					{info?.error === "ambiguous"
						? "Open in more than one tab."
						: info?.status === "denied"
							? outcome.denied
							: info?.status === "unsupported"
								? outcome.unsupported
								: info?.status === "failed"
									? outcome.failed
									: info?.status === "stale"
										? outcome.stale
										: info?.error
											? "Request unavailable."
											: "Control expired. Ask again here."}
				</small>
			);
		return <Panel key={card.id} card={card} port={port} />;
	}
	function Receiver({ where: { session, conversation } }: ComposerButtonProps) {
		const me = useMe(),
			page = useHost();
		const person = me?.kind === "person" ? me.person : undefined;
		const connected = useRegistry(PageConnection) === "connected";
		const [tab, setTab] = useState(() => crypto.randomUUID());
		useLayoutEffect(() => {
			function resume(e: PageTransitionEvent) {
				if (e.persisted) setTab(crypto.randomUUID());
			}
			window.addEventListener("pageshow", resume);
			return () => window.removeEventListener("pageshow", resume);
		}, []);
		const hold = useHeld(
			DeviceReceiver,
			person && session && conversation !== undefined && connected ? { session, conversation, tab } : undefined,
			["permit", "pending"],
		);
		const active = hold.kind === "ready" ? hold.held.plain : undefined;
		const data = hold.kind === "ready" ? hold.held.data : undefined;
		const { overlap } = useAction(active);
		const binding = useRef<ReturnType<typeof deviceRequests> | undefined>(undefined);
		useLayoutEffect(() => {
			if (active && person) void overlap((ctx) => active.open({}, ctx));
		}, [active, person, overlap]);
		useLayoutEffect(() => {
			if (!session || conversation === undefined || !active || !data?.permit || !person) return;
			const scope = { session, conversation };
			let alive = true;
			const valid = () => alive && page.usableRegistry(PageConnection)?.value === "connected";
			binding.current = deviceRequests(port, scope, valid);
			function stop() {
				alive = false;
				binding.current = undefined;
				if (current?.scope === scope) publish();
			}
			window.addEventListener("pagehide", stop);
			return () => {
				window.removeEventListener("pagehide", stop);
				stop();
			};
		}, [session, conversation, active, data?.permit, person, page, port]);
		const last = useRef("");
		const pending = data?.pending;
		useLayoutEffect(() => {
			const request = binding.current;
			if (!data?.permit || !request || !active || !pending || last.current === pending) return;
			last.current = pending;
			void overlap((ctx) => active.take({ id: pending }, ctx))
				.then(async (result) => {
					if (result.kind !== "done" || !result.value || binding.current !== request) return;
					publish();
					const response = await request(pending, result.value);
					if (binding.current !== request || last.current !== pending) return;
					const ack = await overlap((ctx) => active.ack({ id: pending, report: response.report }, ctx));
					if (binding.current === request && last.current === pending && ack.kind === "done" && ack.value)
						publish(response.card);
				})
				.catch(() => {});
		}, [active, pending, overlap, data?.permit]);
		return null;
	}
	composerPart(self, { slot: "below", part: audio.id("device-chat"), component: Receiver });
	toolCard(self, DEVICE_TOOL, { standalone: true, item: Item });
}
