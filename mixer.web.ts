import { audio } from "./plugin.ts";

/** Immutable mark. Only the issuing output lease can use it. */
export interface OutputFrame {
	readonly frame: number;
	readonly rate: number;
}
export interface PlaybackSource {
	readonly active: boolean;
	/** Schedule once. The optional end is exclusive; never loops. */
	start(from: OutputFrame, until?: OutputFrame): boolean;
	/** Linear amplitude in [0,1]. Scheduled changes are ordered. */
	gain(value: number, at?: OutputFrame): boolean;
	/** Permanent: remove this source, including any scheduled start. */
	cut(): void;
}
export interface PlaybackLease {
	readonly rate: number;
	now(): OutputFrame | undefined;
	at(frame: number): OutputFrame | undefined;
	/** Copy finite mono/stereo playback PCM at this lease's rate, never a stream or node. */
	source(planes: readonly Float32Array[], rate: number): PlaybackSource | undefined;
	revoke(): void;
}
export interface PlaybackClient {
	/** Stable while this principal and grant remain valid. Abort immediately on any permission change. */
	permission(): AbortSignal | undefined;
	ready(output: PlaybackLease): void;
	closed(output: PlaybackLease): void;
}
export const PlaybackClients = audio.registry<PlaybackClient, readonly PlaybackClient[]>("playback-clients", {
	version: 1,
});
