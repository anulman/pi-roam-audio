import { type Format, type frame, valid } from "./mse-frame.ts";
import { init, type Packet } from "./mse-mp4.ts";

const rates = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];
const table = Uint16Array.from({ length: 256 }, (_, value) => {
	let crc = value << 8;
	for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 32768 ? 32773 : 0)) & 65535;
	return crc;
});
function frameIndex(n: number) {
	valid(Number.isSafeInteger(n) && n >= 0 && n < 2 ** 31);
	if (n < 128) return [n];
	const a: number[] = [];
	let bytes = 2;
	while (n >= 2 ** (5 * bytes + 1)) bytes++;
	for (let i = 1; i < bytes; i++) {
		a.unshift(128 | (n & 63));
		n >>>= 6;
	}
	return [((255 << (8 - bytes)) & 255) | n, ...a];
}
export class MseGain {
	readonly #format: Format;
	readonly block: number;
	#value = 1;
	#target = 1;
	#next?: number;
	constructor(format: Format) {
		valid(
			format.sampleRate <= 65535 &&
				rates.indexOf(format.sampleRate) > 0 &&
				(format.depth === 16 || format.depth === 24),
		);
		this.#format = format;
		let block = format.block;
		while (block % 2 === 0 && block > format.sampleRate * 0.012) block /= 2;
		valid(block >= 16 && block <= format.sampleRate * 0.012);
		this.block = block;
	}
	target(gain: number) {
		valid(gain === 1 || gain === 0.2);
		this.#target = gain;
	}
	init(head: Uint8Array): Uint8Array<ArrayBuffer> {
		const { sampleRate, channels, depth } = this.#format;
		const info = new Uint8Array(34),
			view = new DataView(info.buffer);
		view.setUint16(0, this.block);
		view.setUint16(2, this.block);
		info.set(head.subarray(10, 18), 10);
		return init(sampleRate, channels, depth, info);
	}
	pack(decoded: ReturnType<typeof frame>): Packet[] {
		const { start, count, pcm } = decoded;
		valid(start % this.block === 0 && (count % this.block === 0 || start + count === this.#format.frames));
		if (this.#next !== start) this.#value = this.#target;
		const packets: Packet[] = [];
		for (let offset = 0; offset < count; offset += this.block) {
			const n = Math.min(this.block, count - offset);
			packets.push({ count: n, data: this.#encode((start + offset) / this.block, pcm, offset, n) });
		}
		this.#next = start + count;
		return packets;
	}
	#encode(index: number, pcm: Int32Array[], offset: number, n: number) {
		const { sampleRate, depth } = this.#format;
		const header = Uint8Array.from([
			255,
			248,
			112 | rates.indexOf(sampleRate),
			(pcm.length - 1) * 16 + (depth === 16 ? 8 : 12),
			...frameIndex(index),
			(n - 1) >> 8,
			n - 1,
		]);
		let crc = 0;
		for (const b of header) {
			crc ^= b;
			for (let j = 0; j < 8; j++) crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255;
		}
		const block = new Uint8Array(header.length + 3 + (1 + n * (depth / 8)) * pcm.length);
		block.set(header);
		let at = header.length;
		block[at++] = crc;
		const decay = Math.exp(-1 / (sampleRate * (this.#target === 1 ? 0.085 : 0.012)));
		let level = this.#value;
		for (const channel of pcm) {
			level = this.#value;
			block[at++] = 2;
			for (let j = offset; j < offset + n; j++) {
				const sample = Math.round(channel[j] * level);
				if (depth === 24) block[at++] = sample >> 16;
				block[at++] = sample >> 8;
				block[at++] = sample;
				level = this.#target + (level - this.#target) * decay;
			}
		}
		this.#value = level;
		crc = 0;
		for (let j = 0; j < at; j++) crc = ((crc << 8) & 65535) ^ table[(crc >> 8) ^ block[j]];
		block[at++] = crc >> 8;
		block[at] = crc;
		return block;
	}
}
