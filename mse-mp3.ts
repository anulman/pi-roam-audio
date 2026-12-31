import type { Compressed } from "./mse-compressed.ts";
import type { Pages } from "./mse-flac.ts";
import { page, reserveSeconds } from "./mse-read.ts";

const samples = 1152;
const rates = [44100, 48000, 32000];
const kbps = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

function check(ok: unknown): asserts ok {
	if (!ok) throw Error("Invalid or unsupported MP3.");
}

// MPEG-1 Layer III only. No free-format, reserved emphasis or rate changes.
export function header(b: Uint8Array, i: number) {
	if (i + 4 > b.length || b[i] !== 255 || (b[i + 1] & 254) !== 250 || (b[i + 3] & 3) === 2) return;
	const sampleRate = rates[(b[i + 2] >> 2) & 3],
		rate = kbps[b[i + 2] >> 4];
	if (!sampleRate || !rate) return;
	const channels: 1 | 2 = b[i + 3] >> 6 === 3 ? 1 : 2;
	const length = Math.floor((144000 * rate) / sampleRate) + ((b[i + 2] >> 1) & 1);
	return { sampleRate, rate, channels, length };
}

function tag(b: Uint8Array, i: number, text: string) {
	for (let n = 0; n < text.length; n++) if (b[i + n] !== text.charCodeAt(n)) return false;
	return true;
}

function skipId3(b: Uint8Array) {
	if (!tag(b, 0, "ID3")) return 0;
	check(b.length >= 10 && b[3] >= 2 && b[3] <= 4);
	let size = 0;
	for (const v of b.subarray(6, 10)) {
		check(v < 128);
		size = size * 128 + v;
	}
	return 10 + size + (b[3] === 4 && b[5] & 16 ? 10 : 0);
}

function index(b: Uint8Array, at: number, size: number) {
	check(!tag(b, 36, "VBRI"));
	const variable = tag(b, at, "Xing");
	if (!variable && !tag(b, at, "Info")) return;
	const view = new DataView(b.buffer, b.byteOffset, b.length);
	let pos = at + 4;
	function word() {
		check(pos + 4 <= b.length);
		pos += 4;
		return view.getUint32(pos - 4);
	}
	const flags = word();
	check(flags <= 15 && flags & 1);
	const packets = word();
	if (flags & 2) check(word() === size);
	let toc: number[] | undefined;
	if (flags & 4) {
		check(pos + 100 <= b.length);
		if (variable) {
			toc = Array.from(b.subarray(pos, pos + 100));
			check(toc[0] === 0 && toc[99] > 0 && toc.every((v, i, a) => !i || v >= a[i - 1]));
			toc.push(256);
		}
		pos += 100;
	}
	check(!variable || toc);
	if (flags & 8) word();
	let delay = 0,
		padding = 0;
	if (tag(b, pos, "LAME") || tag(b, pos, "Lavc") || tag(b, pos, "Lavf")) {
		check(pos + 24 <= b.length);
		delay = (b[pos + 21] << 4) + (b[pos + 22] >> 4);
		padding = ((b[pos + 22] & 15) << 8) + b[pos + 23];
	}
	return { packets, toc, delay, padding };
}

export async function mp3(pages: Pages, signal: AbortSignal): Promise<Compressed> {
	const size = pages.file.size;
	check(Number.isSafeInteger(size) && size >= 128);
	const origin = skipId3(await pages.view(0, 10, signal));
	check(origin < size);
	const head = await pages.view(origin, 40 * 1024, signal);
	const first = header(head, 0);
	check(first && first.length <= head.length);
	const { sampleRate, channels } = first;
	const end = size - (tag(await pages.view(size - 128, 128, signal), 0, "TAG") ? 128 : 0);
	const info = index(head.subarray(0, first.length), channels === 1 ? 21 : 36, end - origin);
	const skip = info ? first.length : 0,
		base = origin + skip;
	const audio = header(head, skip);
	check(audio && audio.sampleRate === sampleRate && audio.channels === channels);
	const toc = info?.toc,
		rate = audio.rate;
	const maxPacket = Math.ceil((144000 * 320) / sampleRate);
	const stride = (144000 * rate) / sampleRate;
	const packets = info?.packets ?? Math.round((end - base) / stride);
	check(
		packets >= 3 &&
			packets * Math.floor((144000 * 32) / sampleRate) <= end - base &&
			end - base <= packets * maxPacket,
	);
	if (!toc) check(Math.abs(packets * stride - (end - base)) <= 2);
	// LAME delay and padding include the encoder, not the 529 samples of synthesis latency.
	const trim = info && info.padding >= 529 ? info.delay + 529 : 0;
	const frames = packets * samples - (trim && info ? info.delay + info.padding : 0);
	check(frames > 0 && Number.isSafeInteger(frames));
	function length(b: Uint8Array, i: number) {
		const f = header(b, i);
		return f && f.channels === channels && f.sampleRate === sampleRate && (toc || f.rate === rate) ? f.length : 0;
	}
	for (let n = 0, i = skip; n < Math.min(24, packets); n++) {
		const len = length(head, i);
		check(len && i + len <= head.length);
		i += len;
	}

	// A Xing table stores hundredths of duration in 1/256-file units. Only use it
	// on a jump. Subsequent windows follow exact packet offsets, even after a seek.
	let cursor = { first: 0, offsets: [base], approx: false };
	async function locate(n: number, s: AbortSignal, anchor = false) {
		if (n === 0) return { offset: base, approx: false };
		const known = cursor.offsets[n - cursor.first];
		if (!anchor && known !== undefined) return { offset: known, approx: cursor.approx };
		if (toc && n <= 128 && !anchor) {
			const head = await pages.view(base, n * maxPacket, s);
			let i = 0;
			for (let j = 0; j < n; j++) {
				const len = length(head, i);
				check(len);
				i += len;
			}
			return { offset: base + i, approx: false };
		}
		// For ordinary jumps only count backwards near EOF. If the Xing estimate
		// overshot, allow up to four pages of packet headers to repair the tail.
		if (toc && (anchor || packets - n <= 128)) {
			const from = Math.max(base, end - (packets - n + 2) * maxPacket);
			check(end - from <= 4 * page);
			const offsets: number[] = [];
			let off = from;
			while (off < end) {
				const tail = await pages.view(off, Math.min(page, end - off), s);
				s.throwIfAborted();
				check(tail.length >= Math.min(page, end - off));
				let i = 0;
				while (i + 4 <= tail.length && off + i < end) {
					const len = length(tail, i);
					if (len && off + i + len <= end) {
						offsets.push(off + i);
						i += len;
					} else {
						offsets.length = 0;
						i++;
					}
				}
				check(i > 0);
				off += i;
			}
			check(offsets.length >= packets - n);
			return { offset: offsets[offsets.length - (packets - n)], approx: false };
		}
		let guess = base + n * stride;
		if (toc) {
			const percent = (n * 100) / packets,
				i = Math.floor(percent);
			guess = origin + ((toc[i] + (toc[i + 1] - toc[i]) * (percent - i)) * (end - origin)) / 256;
		}
		guess = Math.max(base, guess);
		const from = Math.max(base, Math.floor(guess) - (toc ? maxPacket : 2));
		const b = await pages.view(from, 8192, s);
		let best = -1;
		for (let i = 0; i <= Math.ceil(guess) - from + (toc ? maxPacket : 2); i++) {
			let p = i;
			for (let j = 0; j < 3; j++) {
				const len = length(b, p);
				if (!len) break;
				p += len;
				if (j === 2 && (best < 0 || Math.abs(from + i - guess) < Math.abs(best - guess))) best = from + i;
			}
		}
		check(best >= base);
		return { offset: best, approx: !!toc };
	}
	return {
		sampleRate,
		channels,
		frames,
		async window(at, s) {
			s.throwIfAborted();
			check(Number.isSafeInteger(at) && at >= 0 && at < frames);
			// Twelve packets prime even a 511-byte reservoir at 32 kb/s, plus synthesis history.
			const n = Math.max(0, Math.floor((at + trim) / samples) - 12);
			const stop = Math.min(packets, Math.ceil((at + trim + sampleRate * 1.25) / samples));
			// A coarse seek can run out of packets before the advertised end. In
			// that case, resync the final window once from the physical tail.
			for (let attempt = 0; attempt < 2; attempt++) {
				const { offset, approx } = await locate(n, s, attempt > 0);
				const b = await pages.view(offset, (stop - n) * maxPacket, s);
				s.throwIfAborted();
				let bytes = 0;
				const offsets: number[] = [];
				for (let i = n; i < stop; i++) {
					if (approx && offset + bytes === end) break;
					const len = length(b, bytes);
					check(len && bytes + len <= b.length && offset + bytes + len <= end);
					offsets.push(offset + bytes);
					bytes += len;
				}
				if (approx && offset + bytes === end && n + offsets.length < packets) continue;
				if (!approx) check((offset + bytes === end) === (stop === packets));
				cursor = { first: n, offsets, approx };
				pages.file.advance?.({
					offset,
					packets: Math.ceil((reserveSeconds * sampleRate) / samples) + 12,
					probe: (stop - n) * maxPacket,
				});
				return {
					data: new Uint8Array(b.subarray(0, bytes)),
					start: n * samples - trim,
					count: (stop - n) * samples,
				};
			}
			throw Error("Invalid MP3 seek.");
		},
	};
}
