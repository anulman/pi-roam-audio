import type { ProviderDevices } from "./device-contract.ts";
import type { DriverPort } from "./driver-contract.ts";
import type { DuplexDriver } from "./duplex/index.ts";
import type { PlaybackClient } from "./mixer.web.ts";
import { audio } from "./plugin.ts";
export type OutputLoss = "timeout" | "interrupted" | "drift" | "closed" | "ended" | "blocked";
export interface SharedTrack {
	readonly duration: number;
	position(): number;
	play(
		offset: number,
		end: () => void,
		interrupt: (reason?: OutputLoss) => void,
		hold?: (waiting: boolean) => void,
		request?: object,
	): boolean;
	pause(remote?: boolean): void;
	gain?(value: number): boolean;
	quiet(value: boolean): void;
	dispose(): void;
}
export interface StartRequest {
	readonly signal: AbortSignal;
	/** Complete a prepared-element start only after its play promise resolves. */
	finish(): boolean;
}
export interface PcmStream {
	readonly sampleRate: number;
	readonly channels: 1 | 2;
	readonly frames: number;
	read(firstFrame: number, frameCount: number, signal: AbortSignal): Promise<readonly Float32Array[]>;
}
export interface NativeRoute {
	readonly signal: AbortSignal;
	gain(value: number): boolean;
	dispose(): void;
}
export interface SharedOutput {
	readonly startupEpoch?: Promise<number>;
	native?(element: HTMLAudioElement): NativeRoute | undefined;
	readonly epoch: number;
	readonly available: boolean;
	readonly sampleRate: number;
	revoke(): void;
	/** One explicit command on the current hidden route, never restoration or succession. */
	requestStart?(signal: AbortSignal, primerPaused?: boolean): StartRequest | undefined;
	requestSwitch?(active: SharedTrack, signal: AbortSignal, ended?: boolean | "resume"): StartRequest | undefined;
	usePrepared?(signal: AbortSignal, request: object): boolean;
	stream?(
		source: PcmStream,
		signal: AbortSignal,
		request?: object,
		offsetSeconds?: number,
		primerPaused?: boolean,
	): Promise<SharedTrack>;
	decode(data: ArrayBuffer, signal: AbortSignal, request?: object, primerPaused?: boolean): Promise<SharedTrack>;
}
export interface AudioClient {
	/** Falsy to decline. Rotate the token and revoke on permission or account changes. */
	prepare(): boolean | string;
	gesture?(): undefined | (() => void);
	ready(output: SharedOutput): void;
	closed(output: SharedOutput): void;
}

export interface OutputLease {
	readonly idle?: AbortSignal;
	background?(signal: AbortSignal, current: () => boolean, handback?: () => void): void;
	attach(
		context: AudioContext,
		mutedPlayback?: () => AbortSignal | undefined,
		mutedSession?: () => object | undefined,
	): void;
	attached?(): AbortSignal | undefined;
	beforeResume(explicit: boolean): boolean;
	cancel(): void;
}
export interface Participant {
	readonly continuity?: import("./continuity.ts").Continuity;
	hold?(signal: AbortSignal): boolean;
	monitor?(signal: AbortSignal, proof: import("./continuity.ts").Monitor): void;
	readonly devices?: ProviderDevices;
	record?(
		event: Event,
		owner: AbortSignal,
		handle: string,
		lost: () => void,
		frame?: (samples: Float32Array, rate: number) => void,
	): Promise<import("./duplex/recording.ts").Capture>;
	openDuplex(signal: AbortSignal): DuplexDriver;
	preview(signal: AbortSignal, source: Promise<ArrayBuffer>): Promise<void>;
}
export interface ProviderPort {
	provider(key: object): Participant | undefined;
}
export interface ClientPort extends DriverPort {
	client(key: object, receiver: AudioClient, permission: AbortSignal): AbortSignal | undefined;
	pcm(key: object, receiver: PlaybackClient, permission: AbortSignal): AbortSignal | undefined;
}
export const AudioProviders = audio.registry<object, object>("providers", { version: 1 });
export const AudioClients = audio.registry<object, object>("clients", { version: 2 });
export const providerInbox = (id: string) =>
	audio.registry<ProviderPort | undefined, unknown>(`provider-inbox-${id}`, { version: 1 });
export const clientInbox = (id: string) =>
	audio.registry<ClientPort | undefined, unknown>(`client-inbox-${id}`, { version: 1 });
