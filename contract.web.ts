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
	): boolean;
	pause(): void;
	gain?(value: number): boolean;
	quiet(value: boolean): void;
	dispose(): void;
}
export interface SharedOutput {
	readonly epoch: number;
	readonly available: boolean;
	readonly sampleRate: number;
	revoke(): void;
	decode(data: ArrayBuffer, signal: AbortSignal): Promise<SharedTrack>;
}
export interface AudioClient {
	/** Falsy to decline. Rotate the token and revoke on permission or account changes. */
	prepare(): boolean | string;
	gesture?(): undefined | (() => void);
	ready(output: SharedOutput): void;
	closed(output: SharedOutput): void;
}
export const AudioClients = audio.registry<AudioClient, AudioClient | undefined>("clients", { version: 1 });
/** Compatible Voice hook selected on this page, not a claim that audio is playing. */
export const AudioReady = audio.registry<boolean, boolean | undefined>("ready", { version: 1 });
