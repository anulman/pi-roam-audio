const bytes = (...a: number[]) => Uint8Array.from(a),
	txt = (s: string) => new TextEncoder().encode(s),
	u16 = (n: number) => bytes(n >>> 8, n),
	u32 = (n: number) => bytes(n >>> 24, n >>> 16, n >>> 8, n),
	zero = (n: number) => new Uint8Array(n);
function join(...a: Uint8Array[]) {
	const b = zero(a.reduce((n, x) => n + x.length, 0));
	let p = 0;
	for (const x of a) {
		b.set(x, p);
		p += x.length;
	}
	return b;
}
function box(t: string, ...a: Uint8Array[]) {
	const data = join(txt(t), ...a);
	return join(u32(4 + data.length), data);
}
const full = (t: string, v: number, ...a: Uint8Array[]) => box(t, u32(v), ...a);
const mt = join(u32(65536), zero(12), u32(65536), zero(12), u32(1 << 30));
export function init(rate: number, c: number, depth: number, info: Uint8Array) {
	const mvhd = full("mvhd", 0, zero(8), u32(rate), zero(4), u32(65536), u16(256), zero(10), mt, zero(24), u32(2));
	const tkhd = full("tkhd", 7, zero(8), u32(1), zero(20), u16(256), zero(2), mt, zero(8));
	const mdhd = full("mdhd", 0, zero(8), u32(rate), zero(4), u16(0x55c4), zero(2));
	const hdlr = full("hdlr", 0, zero(4), txt("soun"), zero(12), txt("Sound\0"));
	const dfLa = full("dfLa", 0, bytes(128, 0, 0, 34), info);
	const entry = box("fLaC", zero(6), u16(1), zero(8), u16(c), u16(depth), zero(4), u32(rate * 65536), dfLa);
	const stbl = box(
		"stbl",
		full("stsd", 0, u32(1), entry),
		full("stts", 0, zero(4)),
		full("stsc", 0, zero(4)),
		full("stsz", 0, zero(8)),
		full("stco", 0, zero(4)),
	);
	const minf = box("minf", full("smhd", 0, zero(4)), box("dinf", full("dref", 0, u32(1), full("url ", 1))), stbl);
	return join(
		box("ftyp", txt("iso6"), u32(0), txt("iso6mp41")),
		box(
			"moov",
			mvhd,
			box("trak", tkhd, box("mdia", mdhd, hdlr, minf)),
			box("mvex", full("trex", 0, u32(1), u32(1), zero(12))),
		),
	);
}
export type Packet = { count: number; data: Uint8Array };
export function fragment(sequence: number, first: number, chunks: Packet[]) {
	const spans = chunks.map(({ count, data }) => join(u32(count), u32(data.length)));
	const moof = (size: number) =>
		box(
			"moof",
			full("mfhd", 0, u32(sequence)),
			box(
				"traf",
				full("tfhd", 0x20000, u32(1)),
				full("tfdt", 0x1000000, u32(Math.floor(first / 2 ** 32)), u32(first)),
				full("trun", 0x301, u32(spans.length), u32(size), ...spans),
			),
		);
	const header = moof(moof(0).length + 8);
	return join(header, box("mdat", ...chunks.map(({ data }) => data)));
}
