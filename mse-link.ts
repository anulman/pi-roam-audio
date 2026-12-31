import type { ReadPurpose } from "./driver-contract.ts";
import type { StreamStage } from "./mse-pump.ts";
import type { Chunk } from "./mse-read.ts";

export type Tick = {
	type:
		| "play"
		| "pause"
		| "playing"
		| "timeupdate"
		| "seeking"
		| "seeked"
		| "waiting"
		| "ratechange"
		| "cue"
		| "hold"
		| "resume"
		| "seek"
		| "voice"
		| "level";
	at: number;
	paused: boolean;
	seeking: boolean;
	ended: boolean;
	ready: number;
	rate: number;
	epoch: number;
	gain: number;
	speech: boolean;
	held: boolean;
};
export type Input =
	| { type: "prepare"; managed: boolean }
	| { type: "start"; initial: number; inline: boolean; tick: Tick }
	| { type: "tick"; tick: Tick }
	| { type: "head"; pcmWave?: true; size: number; data: Chunk }
	| { type: "page"; id: number; data?: Chunk }
	| { type: "silenced" };
export type Output =
	| { type: "ready"; pcmWave?: true; handle: MediaSourceHandle }
	| { type: "closed" | "error" | "cancel" | "silence" }
	| { type: "stage"; stage: StreamStage }
	| { type: "read"; id: number; epoch: number; offset: number; length: number; purpose: ReadPurpose }
	| { type: "land"; at: number; epoch: number }
	| { type: "cue"; end?: number; epoch: number };
