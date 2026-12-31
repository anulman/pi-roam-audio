import { arr, lit, method, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { audio } from "./plugin.ts";

const id = str({ max: 128 });
const stamp = str({ max: 128 });
const Source = union([
	obj({ kind: lit("git"), id, url: str({ max: 512 }), commit: str({ max: 40 }), stamp }),
	obj({ kind: lit("npm"), id, name: str({ max: 128 }), version: str({ max: 64 }), stamp }),
]);
export type Source = Static<typeof Source>;
export const Sources = audio.remote("sources", {
	version: 4,
	params: { absent: id, ids: str({ max: 4128 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { eligible: arr(Source, { max: 32 }) },
	methods: { verify: method(obj({}), arr(Source, { max: 3 })) },
});
