import type { ReadPurpose } from "./driver-contract.ts";
import type { DecodeRequest, Samples } from "./mse-compressed.ts";
import type { StreamStage } from "./mse-pump.ts";
import type { Chunk, Horizon } from "./mse-read.ts";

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
	| {
			type: "head";
			rolling?: true;
			compressed?: "audio/mpeg" | "audio/mp4";
			pcmWave?: true;
			size: number;
			data: Chunk;
	  }
	| { type: "page"; id: number; data?: Chunk }
	| { type: "samples"; id: number; samples?: Samples }
	| { type: "silenced" };
export type Output =
	| { type: "ready"; compressed?: true; pcmWave?: true; handle: MediaSourceHandle }
	| { type: "started" | "closed" | "error" | "cancel" | "silence" }
	| { type: "stage"; stage: StreamStage }
	| ({ type: "decode"; id: number; epoch: number } & DecodeRequest)
	| { type: "read"; id: number; epoch: number; offset: number; length: number; purpose: ReadPurpose }
	| { type: "advance"; epoch: number; plan: Horizon }
	| { type: "land"; at: number; epoch: number }
	| { type: "cue"; end?: number; epoch: number };
