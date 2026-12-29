export interface MediaFile {
	size: number;
	mime: string;
	length?(signal: AbortSignal): Promise<number>;
	read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
}
export interface Item extends MediaFile {
	id: string;
	title: string;
	artist?: string;
	album?: string;
	filename?: string;
}
export interface Selection {
	current: Item;
	next?: Item;
	previous?: Item;
}
export interface Snapshot {
	id?: string;
	phase: "idle" | "loading" | "playing" | "paused" | "suspended" | "ended" | "error";
	position: number;
	duration: number;
	seekable: boolean;
	reason?: string;
	prepared: boolean;
}
export type DriverCommand =
	| { type: "play"; selection?: Selection; offset?: number }
	| { type: "pause" | "stop" | "next" | "previous" }
	| { type: "seek"; position: number }
	| { type: "queue"; selection: Selection }
	| { type: "configure"; lock: boolean; shared: boolean; duck: boolean; quiet: boolean };
export type DriverEvent = CustomEvent<Snapshot>;
export interface Driver extends EventTarget {
	readonly signal: AbortSignal;
	snapshot(): Snapshot;
	dispatch(command: DriverCommand): boolean;
}
export interface DriverPort {
	driver(key: object, permission: AbortSignal): Driver | undefined;
}
