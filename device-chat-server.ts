import {
	allow,
	constant,
	deny,
	type FacetHost,
	forbidden,
	PI_WORKSPACE,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, RolePersons, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { type Answer, type Command, DeviceReceiver, DeviceSender, type Report } from "./device-chat.ts";

type Pending = { id: string; deadline: number; command: Command; taken: boolean; finish: (result: Answer) => void };
type Peer = {
	person: string;
	allowed: () => boolean;
	permit: (id: string) => void;
	notify: (id: string) => void;
	pending?: Pending;
};
const key = (session: string, conversation: string) => JSON.stringify([session, conversation]);
export function deviceHub() {
	const live = new Map<string, Set<Peer>>();
	function rotate(k: string, group: Set<Peer>) {
		for (const p of group) {
			p.pending?.finish({ error: "unconfirmed" });
			p.permit(group.size === 1 ? crypto.randomUUID() : "");
		}
		if (!group.size) live.delete(k);
	}
	return {
		connect(k: string, p: Peer) {
			const group = live.get(k) ?? new Set<Peer>();
			live.set(k, group);
			group.add(p);
			rotate(k, group);
			function current(id: string) {
				const w = p.pending;
				return w && w.id === id && group.size === 1 && group.has(p) && p.allowed() && performance.now() < w.deadline
					? w
					: undefined;
			}
			return {
				take(id: string) {
					const w = current(id);
					if (!w || w.taken) return null;
					w.taken = true;
					return w.command;
				},
				ack(id: string, report: Report) {
					const w = current(id);
					if (!w?.taken) return false;
					if (
						report.devices &&
						(w.command.cmd !== "list" ||
							report.devices.some((x) => /[\p{Cc}\p{Cf}]/u.test(x.label)) ||
							new Set(report.devices.map((r) => r.handle)).size !== report.devices.length)
					) {
						w.finish({ error: "invalid" });
						return false;
					}
					w.finish({ card: id, report });
					return true;
				},
				close() {
					if (!group.delete(p)) return;
					p.pending?.finish({ error: "unconfirmed" });
					p.permit("");
					rotate(k, group);
				},
			};
		},
		async send(k: string, author: string, command: Command, signal?: AbortSignal): Promise<Answer> {
			if (command.handle && command.cmd !== "input" && command.cmd !== "output") return { error: "invalid" };
			const group = live.get(k);
			if (!group?.size) return { error: "offline" };
			if (group.size !== 1) return { error: "ambiguous" };
			const p = group.values().next().value;
			if (!p || p.person !== author || !p.allowed()) return { error: "forbidden" };
			if (p.pending) return { error: "busy" };
			if (signal?.aborted) return { error: "unconfirmed" };
			return new Promise((resolve) => {
				const id = crypto.randomUUID();
				const cancel = () => finish({ error: "unconfirmed" });
				const timer = setTimeout(cancel, 4000);
				function finish(a: Answer) {
					if (p?.pending?.id !== id) return;
					delete p.pending;
					signal?.removeEventListener("abort", cancel);
					clearTimeout(timer);
					p.notify("");
					resolve(a);
				}
				p.pending = { id, deadline: performance.now() + 4000, command, taken: false, finish };
				signal?.addEventListener("abort", cancel, { once: true });
				p.notify(id);
			});
		},
	};
}
export function serveDevices(host: FacetHost<PiRoamPrincipal>) {
	const hub = deviceHub();
	host.serve(
		DeviceReceiver,
		({ session, conversation }, who, _params, self) => {
			if (who.kind !== "person") throw forbidden("Person required");
			const person = who.person,
				people = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
			const access = self.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
			const allowed = () =>
				people.value.length === 1 && people.value[0] === person && !!access.value?.ticks.includes("send");
			const pending = self.writable(""),
				permit = self.writable("");
			let disposed = false;
			let binding: ReturnType<typeof hub.connect> | undefined;
			function close() {
				binding?.close();
				binding = undefined;
			}
			self.open(
				async () => {},
				() => {
					disposed = true;
					close();
				},
			);
			self.on(people, () => {
				if (!allowed()) close();
			});
			self.on(access, () => {
				if (!allowed()) close();
			});
			return {
				pending: self.derive([pending], ([x]) => x),
				permit: self.derive([permit], ([x]) => x),
				open: async () => {
					if (disposed || !allowed()) return false;
					binding ??= hub.connect(key(session, conversation), {
						person,
						allowed,
						permit: (id) => {
							if (!disposed) permit.set(id);
						},
						notify: (id) => {
							if (!disposed) pending.set(id);
						},
					});
					return true;
				},
				take: async ({ id }) => binding?.take(id) ?? null,
				ack: async ({ id, report }) => binding?.ack(id, report) ?? false,
			};
		},
		{
			admit: ({ session }, who, self) => {
				if (who.kind !== "person") return constant(deny("Person required"));
				const access = self.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
				return self.derive([self.get(RolePersons, { workspace: PI_WORKSPACE }).persons, access], ([people, a]) =>
					people.length === 1 && people[0] === who.person && a?.ticks.includes("send")
						? allow({})
						: deny("Personal conversation required"),
				);
			},
		},
	);
	host.serve(
		DeviceSender,
		({ conversation }, _who, { session }) => ({
			send: ({ author, command }, ctx) => hub.send(key(session, conversation), author, command, ctx.abortSignal),
		}),
		{
			admit: (_params, who) =>
				constant(who.kind === "worker" ? allow({ session: who.session }) : deny("Session only")),
		},
	);
}
