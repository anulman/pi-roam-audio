import type { ClientDevices } from "./device-contract.ts";
import type { Clock, Listener, TransportView } from "./transport-contract.ts";
export type ReadPurpose = "current" | "prefetch" | "warm";
export interface MediaFile {
	available?(): boolean;
	/** Immutable, privately readable revision. Abort on any loss of read authority. */
	windowLease?(): { signal: AbortSignal; active(): boolean };
	blob?(signal: AbortSignal): Blob | Promise<Blob>;
	size: number;
	mime: string;
	length?(signal: AbortSignal): Promise<number>;
	read(offset: number, length: number, signal: AbortSignal, purpose?: ReadPurpose): Promise<Uint8Array<ArrayBuffer>>;
}
export interface Item extends MediaFile {
	rangeOnly?: boolean;
	resolve?(
		signal: AbortSignal,
		route: "range" | "blob" | undefined,
		accepts: (header: Uint8Array) => boolean,
	): Promise<number | Blob>;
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
	rate?: number;
	phase: "idle" | "buffering" | "loading" | "playing" | "paused" | "suspended" | "ended" | "error";
	position: number;
	duration: number;
	seekable: boolean;
	reason?: string;
	prepared: boolean;
	route?: "range" | "blob";
	gain?: number;
}
export type DriverCommand =
	| { type: "switch"; from: string; selection: Selection; explicitRequest: true }
	| { type: "rate"; rate: number }
	| { type: "play"; selection?: Selection; offset?: number; explicitRequest?: true }
	| { type: "pause" | "stop" | "next" | "previous" }
	| { type: "seek"; position: number }
	| { type: "queue"; selection: Selection }
	| {
			type: "configure";
			ranges?: boolean;
			lock: boolean;
			shared: boolean;
			idleVoice?: boolean;
			duck: boolean;
			quiet: boolean;
	  };
export type DriverEvent = CustomEvent<Snapshot>;
export type DriverEventName =
	| "change"
	| "play"
	| "pause"
	| "suspend"
	| "ended"
	| "stop"
	| "native-stop"
	| "seeking"
	| "seeked"
	| "error"
	| "sourcechange"
	| "ready";
export interface Driver extends EventTarget {
	readonly continuity?: import("./continuity.ts").Continuity;
	readonly devices?: ClientDevices;
	addEventListener(
		type: DriverEventName,
		listener: (event: DriverEvent) => void,
		options?: boolean | AddEventListenerOptions,
	): void;
	addEventListener(
		type: string,
		listener: EventListenerOrEventListenerObject | null,
		options?: boolean | AddEventListenerOptions,
	): void;
	readonly signal: AbortSignal;
	supports?(mime: string, source: "blob" | "range"): boolean;
	snapshot(): Snapshot;
	voiceOutput?(): "idle" | "solo" | "pending" | "shared" | "held";
	preparedRoute?(): "range" | "blob" | undefined;
	acceptsFlac?(header: Uint8Array): boolean;
	acceptsCompressed?(file: MediaFile, signal: AbortSignal): Promise<boolean>;
	acceptsWave?(header: Uint8Array, size: number): boolean;
	listen?(initial: TransportView, prior?: Listener): Listener | undefined;
	position?(clock: Clock, duration: number, now: number): number;
	continueAfterGap?(id: string): void;
	dispatch(command: DriverCommand): boolean;
}
export interface DriverPort {
	driver(key: object, permission: AbortSignal): Driver | undefined;
}
