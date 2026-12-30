import { arr, method, obj, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { audio } from "./plugin.ts";

const id = str({ max: 128 });
const Source = obj({ id, url: str({ max: 512 }), commit: str({ max: 40 }) });
export type Source = Static<typeof Source>;
export const Sources = audio.remote("sources", {
	version: 3,
	params: { absent: id, ids: str({ max: 4128 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { eligible: arr(Source, { max: 32 }) },
	methods: { verify: method(obj({}), arr(Source, { max: 3 })) },
});
