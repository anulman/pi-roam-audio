import {
	arr,
	bool,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { audio } from "./plugin.ts";

export const DEVICE_TOOL = "audio_devices";
const token = str({ max: 36, pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" });
export const Command = obj({
	cmd: oneOf("list", "setup", "input", "output", "picker", "start-voice", "play"),
	handle: opt(token),
});
export type Command = Static<typeof Command>;
const device = obj({
	handle: token,
	label: str({ max: 100 }),
	kind: oneOf("input", "output"),
	active: bool(),
	requested: bool(),
	selectable: bool(),
});
const report = obj({
	status: oneOf("gesture", "stale", "hidden", "denied", "unsupported", "unavailable", "failed", "ready", "busy"),
	devices: opt(arr(device, { max: 64 })),
	route: opt(oneOf("none", "direct", "shared")),
	voice: opt(oneOf("unavailable", "stopped", "starting", "active", "stopping", "reconnecting")),
});
export type Report = Static<typeof report>;
export const Answer = union([
	obj({ error: oneOf("invalid", "busy", "offline", "ambiguous", "forbidden", "unconfirmed") }),
	obj({ card: token, report }),
]);
export type Answer = Static<typeof Answer>;
export const DeviceReceiver = audio.remote(
	"device-receiver",
	{
		version: 1,
		params: { session: SessionId, conversation: ConversationKey, tab: token },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { pending: str({ max: 36 }), permit: str({ max: 36 }) },
		methods: {
			open: method(obj({}), bool()),
			take: method(obj({ id: token }), union([Command, nul()])),
			ack: method(obj({ id: token, report }), bool()),
		},
	},
	{ linger: false },
);
export const DeviceSender = audio.remote("device-sender", {
	version: 1,
	params: { conversation: ConversationKey },
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: { send: method(obj({ author: PersonId, command: Command }), Answer) },
});
