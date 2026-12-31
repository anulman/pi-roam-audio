import type { Compressed } from "./mse-compressed.ts";
import type { Pages } from "./mse-flac.ts";
import { page, reserveSeconds } from "./mse-read.ts";

type Span = { start: number; end: number };
function check(ok: unknown): asserts ok {
	if (!ok) throw Error("Invalid or unsupported M4A.");
}
function view(a: Uint8Array) {
	return new DataView(a.buffer, a.byteOffset, a.byteLength);
}
function wide(d: DataView, at: number) {
	const n = Number(d.getBigUint64(at));
	check(Number.isSafeInteger(n));
	return n;
}
async function copy(pages: Pages, start: number, length: number, signal: AbortSignal) {
	const data = new Uint8Array(length);
	for (let i = 0; i < length; i += page) {
		signal.throwIfAborted();
		const n = Math.min(page, length - i),
			bytes = await pages.view(start + i, n, signal);
		signal.throwIfAborted();
		check(bytes.length >= n);
		data.set(bytes.subarray(0, n), i);
	}
	return data;
}
// Skip mdat, artwork and unknown boxes by size, even when moov follows a 64-bit mdat.
function metadata(pages: Pages, signal: AbortSignal) {
	let remaining = 8 * 1024 * 1024,
		headers = 96,
		jumps = 12,
		base = -Infinity;
	// Pin only the first moov page while walking nested tables. Otherwise a large
	// stsz evicts the headers and each parent lookup can trigger another range.
	let anchor: Uint8Array | undefined,
		origin = 0;
	async function read(at: number, length: number) {
		signal.throwIfAborted();
		if (anchor && at >= origin && at + length <= origin + anchor.length)
			return view(anchor.subarray(at - origin, at - origin + length));
		return view(await copy(pages, at, length, signal));
	}
	async function children(parent: Span, ...wanted: string[]) {
		const found: Record<string, Span> = Object.create(null);
		for (let at = parent.start; at < parent.end; ) {
			check(--headers >= 0 && parent.end - at >= 8);
			if (at < base || at + 16 > base + page) {
				check(--jumps >= 0);
				base = at;
			}
			const d = await read(at, Math.min(16, parent.end - at));
			const size = d.getUint32(0),
				type = String.fromCharCode(d.getUint8(4), d.getUint8(5), d.getUint8(6), d.getUint8(7));
			const start = at + (size === 1 ? 16 : 8),
				end = at + (size === 1 ? wide(d, 8) : size || parent.end - at);
			check(
				start <= end &&
					end <= parent.end &&
					!["moof", "mvex", "sinf", "pssh", "senc", "saio", "saiz", "ctts"].includes(type),
			);
			if (wanted.includes(type)) {
				check(!found[type]);
				found[type] = { start, end };
				if (type === "moov") {
					origin = at;
					anchor = await pages.view(at, 1, signal);
				}
			}
			at = end;
		}
		return found;
	}
	async function body(span: Span, limit = 256) {
		check(span && span.end - span.start <= limit);
		remaining -= span.end - span.start;
		check(remaining >= 0);
		return read(span.start, span.end - span.start);
	}
	return { children, body };
}
const zero = (n: number) => new Uint8Array(n),
	text = (s: string) => new TextEncoder().encode(s),
	word = (n: number) => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
function join(...parts: Uint8Array[]) {
	const result = zero(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const part of parts) {
		result.set(part, at);
		at += part.length;
	}
	return result;
}
function box(name: string, ...parts: Uint8Array[]) {
	return join(word(8 + parts.reduce((n, p) => n + p.length, 0)), text(name), ...parts);
}
function full(name: string, ...parts: Uint8Array[]) {
	return box(name, word(0), ...parts);
}
function descriptor(d: DataView, i: number, tag: number) {
	check(d.getUint8(i++) === tag);
	let size = 0;
	for (let n = 0; n < 4; n++) {
		const b = d.getUint8(i++);
		size = size * 128 + (b & 127);
		if (b < 128) {
			check(i + size <= d.byteLength);
			return new DataView(d.buffer, d.byteOffset + i, size);
		}
	}
	throw Error("Invalid descriptor");
}
function codec(d: DataView) {
	check(
		d.getUint32(0) === 0 &&
			d.getUint32(4) === 1 &&
			d.getUint32(8) === d.byteLength - 8 &&
			d.getUint16(22) === 1 &&
			!d.getUint16(24),
	);
	const sampleRate = d.getUint16(40),
		channelField = d.getUint16(32);
	check([32000, 44100, 48000].includes(sampleRate) && !d.getUint16(42) && (channelField === 1 || channelField === 2));
	const size = d.getUint32(44);
	check(size >= 12 && size + 44 <= d.byteLength && !d.getUint32(52));
	// Permit only ancillary bitrate/channel/source-depth boxes after the codec.
	for (let at = 44 + size; at < d.byteLength; ) {
		const length = d.getUint32(at);
		check(
			length >= 8 &&
				at + length <= d.byteLength &&
				[0x62747274, 0x6368616e, 0x73627464].includes(d.getUint32(at + 4)),
		);
		at += length;
	}
	if (d.getUint32(12) === 0x616c6163) {
		const channels = d.getUint8(65),
			depth = d.getUint8(61);
		check(
			size === 36 &&
				d.getUint32(48) === 0x616c6163 &&
				d.getUint32(56) === 4096 &&
				d.getUint8(60) === 0 &&
				[16, 24].includes(depth) &&
				d.getUint16(62) === 0x280a &&
				d.getUint8(64) === 14 &&
				channels === channelField &&
				d.getUint32(76) === sampleRate,
		);
		const config = full(
			"alac",
			word(4096),
			Uint8Array.of(0, depth, 40, 10, 14, channels, 0, 255),
			zero(8),
			word(sampleRate),
		);
		return { sampleRate, channels, block: 4096, depth, config };
	}
	check(d.getUint32(12) === 0x6d703461 && d.getUint32(48) === 0x65736473);
	const es = descriptor(new DataView(d.buffer, d.byteOffset + 56, size - 12), 0, 3);
	check(!es.getUint8(2));
	const dec = descriptor(es, 3, 4);
	check(dec.getUint8(0) === 64 && dec.getUint8(1) >> 2 === 5);
	const asc = descriptor(dec, 13, 5),
		bits = asc.getUint16(0),
		channels = (bits >> 3) & 15;
	check(
		bits >> 11 === 2 &&
			[48000, 44100, 32000][((bits >> 7) & 15) - 3] === sampleRate &&
			(channels === 1 || channels === 2) &&
			!(bits & 7),
	);
	// Optional explicit SBR-absent sync extension written by FFmpeg.
	check(asc.byteLength === 2 || (asc.byteLength === 5 && asc.getUint16(2) === 0x56e5 && !asc.getUint8(4)));
	const config = full(
		"esds",
		Uint8Array.of(3, 25, 0, 1, 0, 4, 17, 64, 21, 0, 24, 0),
		zero(8),
		Uint8Array.of(5, 2, bits >> 8, bits, 6, 1, 2),
	);
	return { sampleRate, channels, block: 1024, depth: 16, config };
}
type Format = ReturnType<typeof codec>;
// Core Audio otherwise discards 2112 samples from *each* AAC window. These
// are raw packet windows: trim the source timeline only once, outside decode.
function noPriming(count: number) {
	const handler = full("hdlr", word(0), text("mdirappl"), zero(10));
	const fields = ` 00000000 00000000 00000000 ${count.toString(16).toUpperCase().padStart(16, "0")}${" 00000000".repeat(8)}`;
	const tag = box(
		"----",
		full("mean", text("com.apple.iTunes")),
		full("name", text("iTunSMPB")),
		box("data", word(1), word(0), text(fields)),
	);
	return box("udta", full("meta", handler, box("ilst", tag)));
}
// Rebuild one self-contained chunk. Never pass through file-supplied boxes, URLs or edit lists.
function mux(f: Format, sizes: number[], count: number, payload: Uint8Array) {
	const one = word(1),
		rate = word(f.sampleRate),
		duration = word(count),
		matrix = join(word(65536), zero(12), word(65536), zero(12), word(1 << 30));
	const ftyp = box("ftyp", text("M4A "), word(0), text("M4A mp42isom"));
	const mvhd = full("mvhd", zero(8), rate, duration, word(65536), word(1 << 24), zero(8), matrix, zero(24), word(2));
	const tkhd = box("tkhd", word(7), zero(8), one, zero(4), duration, zero(12), word(1 << 24), matrix, zero(8));
	const mdhd = full("mdhd", zero(8), rate, duration, word(0x55c40000));
	const hdlr = full("hdlr", zero(4), text("soun"), zero(13));
	const entry = box(
		f.block === 1024 ? "mp4a" : "alac",
		zero(4),
		one,
		zero(8),
		word(f.channels * 65536 + f.depth),
		zero(4),
		word(f.sampleRate * 65536),
		f.config,
	);
	const n = word(sizes.length),
		tail = count % f.block;
	const runs =
		tail && sizes.length > 1
			? [word(2), word(sizes.length - 1), word(f.block), one, word(tail)]
			: [one, n, word(tail || f.block)];
	const stbl = box(
		"stbl",
		full("stsd", one, entry),
		full("stts", ...runs),
		full("stsc", one, one, n, one),
		full("stsz", word(0), n, ...sizes.map(word)),
		full("stco", one, word(ftyp.length + 8)),
	);
	const dinf = box("dinf", full("dref", one, box("url ", one)));
	const minf = box("minf", full("smhd", zero(4)), dinf, stbl);
	return join(
		ftyp,
		word(payload.length + 8),
		text("mdat"),
		payload,
		box(
			"moov",
			mvhd,
			box("trak", tkhd, box("mdia", mdhd, hdlr, minf)),
			f.block === 1024 ? noPriming(count) : zero(0),
		),
	);
}
// Single audio track: verify all chunks are contiguous in mdat. Keep sparse seek
// checkpoints instead of allocating a JS object or a 64-bit offset per packet.
function index(sz: DataView, sc: DataView, co: DataView, stride: number, mdat: Span, block: number) {
	const fixed = sz.getUint32(4),
		packets = sz.getUint32(8),
		runs = sc.getUint32(4),
		chunks = co.getUint32(4);
	check(!sz.getUint32(0) && !sc.getUint32(0) && !co.getUint32(0));
	check(packets > 0 && packets <= 2097152 && sz.byteLength === (fixed ? 12 : 12 + packets * 4));
	check(
		runs > 0 &&
			runs <= chunks &&
			chunks <= packets &&
			sc.byteLength === 8 + runs * 12 &&
			co.byteLength === 8 + stride * chunks &&
			sc.getUint32(8) === 1,
	);
	const size = (i: number) => fixed || sz.getUint32(12 + i * 4);
	const points = new Float64Array(Math.ceil(packets / 256));
	let packet = 0,
		offset = 0,
		run = 0;
	for (let chunk = 1; chunk <= chunks; chunk++) {
		const p = 8 + (chunk - 1) * stride,
			base = stride === 8 ? wide(co, p) : co.getUint32(p);
		check(chunk === 1 ? base >= mdat.start : base === offset);
		offset = base;
		if (run + 1 < runs && chunk === sc.getUint32(20 + 12 * run)) run++;
		const count = sc.getUint32(12 + 12 * run);
		check(count > 0 && packet + count <= packets && sc.getUint32(16 + 12 * run) === 1);
		for (let i = 0; i < count; i++, packet++) {
			if (!(packet % 256)) points[packet / 256] = offset;
			const length = size(packet);
			check(length > 0 && length <= (block === 1024 ? 8192 : 32768));
			offset += length;
		}
		check(offset <= mdat.end);
	}
	check(packet === packets && run + 1 === runs);
	return {
		packets,
		size,
		locate(first: number) {
			let at = points[Math.floor(first / 256)];
			for (let i = first - (first % 256); i < first; i++) at += size(i);
			return at;
		},
	};
}
function timing(stts: DataView, packets: number, block: number) {
	const runs = stts.getUint32(4);
	check(!stts.getUint32(0) && (runs === 1 || runs === 2) && stts.byteLength === 8 + 8 * runs);
	if (runs === 2)
		check(
			stts.getUint32(8) === packets - 1 && packets > 1 && stts.getUint32(12) === block && stts.getUint32(16) === 1,
		);
	else check(stts.getUint32(8) === packets);
	const tail = stts.getUint32(4 + runs * 8);
	check(tail > 0 && tail <= block && (tail === block || packets === 1 || runs === 2));
	return (packets - 1) * block + tail;
}
function scale(header: DataView) {
	const v = header.getUint8(0);
	check(v <= 1);
	return header.getUint32(v ? 20 : 12);
}
export async function m4a(pages: Pages, signal: AbortSignal): Promise<Compressed> {
	const { size } = pages.file;
	check(Number.isSafeInteger(size) && size >= 16);
	const { children, body } = metadata(pages, signal);
	const { ftyp, moov, mdat } = await children({ start: 0, end: size }, "ftyp", "moov", "mdat");
	check(ftyp && moov && mdat);
	const { trak, mvhd } = await children(moov, "trak", "mvhd");
	check(trak && mvhd);
	const { mdia, edts } = await children(trak, "mdia", "edts");
	check(mdia);
	const { mdhd, hdlr, minf } = await children(mdia, "mdhd", "hdlr", "minf");
	check(minf && (await body(hdlr)).getUint32(8) === 0x736f756e);
	const { stbl, dinf } = await children(minf, "stbl", "dinf");
	check(stbl && dinf);
	const ref = await body((await children(dinf, "dref")).dref);
	check(
		ref.byteLength === 20 &&
			!ref.getUint32(0) &&
			ref.getUint32(4) === 1 &&
			ref.getUint32(8) === 12 &&
			ref.getUint32(12) === 0x75726c20 &&
			ref.getUint32(16) === 1,
	);
	const { stsd, stsc, stsz, stco, co64, stts } = await children(stbl, "stsd", "stsc", "stsz", "stco", "co64", "stts");
	check(!!stco !== !!co64);
	const format = codec(await body(stsd, 4096)),
		{ sampleRate, channels, block } = format;
	check((channels === 1 || channels === 2) && scale(await body(mdhd)) === sampleRate);
	const times = await body(stts),
		limit = 8 * 1024 * 1024;
	const {
		size: packetSize,
		packets,
		locate,
	} = index(
		await body(stsz, limit),
		await body(stsc, limit),
		await body(stco || co64, limit),
		co64 ? 8 : 4,
		mdat,
		block,
	);
	const total = timing(times, packets, block);
	let skip = 0,
		frames = total;
	if (edts) {
		const edit = await body((await children(edts, "elst")).elst),
			movieRate = scale(await body(mvhd)),
			v = edit.getUint32(0);
		check(
			movieRate > 0 &&
				(v === 0 || v === 0x1000000) &&
				edit.getUint32(4) === 1 &&
				edit.byteLength === (v ? 28 : 20) &&
				edit.getUint32(v ? 24 : 16) === 65536,
		);
		skip = v ? wide(edit, 16) : edit.getUint32(12);
		const duration = v ? wide(edit, 8) : edit.getUint32(8);
		check(skip < total && Number.isSafeInteger(duration * sampleRate));
		frames = Math.min(total - skip, Math.round((duration * sampleRate) / movieRate));
		check(frames > 0);
	}
	return {
		sampleRate,
		channels,
		frames,
		async window(at, stop) {
			check(Number.isInteger(at) && at >= 0 && at < frames);
			const first = Math.max(0, Math.floor((at + skip - sampleRate * 0.14) / block)),
				end = Math.min(packets, Math.ceil((at + skip + sampleRate * 1.1) / block));
			const sizes = Array.from({ length: end - first }, (_, i) => packetSize(first + i));
			const length = sizes.reduce((a, b) => a + b, 0);
			check(length <= 1024 * 1024 - 4096);
			const payload = await copy(pages, locate(first), length, stop);
			if (pages.file.advance) {
				const last = Math.min(packets, Math.ceil((at + skip + reserveSeconds * sampleRate) / block)) - 1;
				pages.file.advance({ offset: locate(first), end: locate(last) + packetSize(last) });
			}
			const count = (block === 4096 ? Math.min(total, end * block) : end * block) - first * block;
			return { data: mux(format, sizes, count, payload), start: first * block - skip, count };
		},
	};
}
