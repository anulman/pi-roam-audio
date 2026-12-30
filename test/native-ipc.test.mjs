import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { RangeBudget } from "../native-frame.ts";
import { serve } from "../stream-worker.ts";

const page = 262144;
const base = "https://host.invalid/x/anulman.audio/stream/";
const key = `item/${crypto.randomUUID()}`;
function scope(onOpen, owner = "frame") {
	const events = {};
	const previous = globalThis.location;
	globalThis.location = new URL("bridge.js", base);
	try {
		serve({
			clients: {
				async get(id) {
					return id === "frame" ? { url: base + owner, postMessage: onOpen } : undefined;
				},
			},
			addEventListener(event, f) {
				events[event] = f;
			},
		});
	} finally {
		globalThis.location = previous;
	}
	return ({ path = key, range, method = "GET", destination = "audio", clientId = "frame", signal } = {}) => {
		const request = new Request(base + path, { method, headers: range ? { Range: range } : {}, signal });
		Object.defineProperty(request, "destination", { value: destination });
		let response;
		events.fetch({
			clientId,
			request,
			respondWith(r) {
				response = r;
			},
		});
		return response;
	};
}
function source(t, { size = page * 4, mime = "audio/flac", protocol = "pi-audio/1" } = {}) {
	const pulls = [];
	const transfers = [];
	const ports = [];
	const fetch = scope((offer, [port]) => {
		assert.deepEqual(offer, { protocol: "pi-audio/1", key });
		ports.push(port);
		port.onmessage = ({ data }) => {
			if (!data) {
				port.close();
				return;
			}
			pulls.push(data);
			const [at, n] = data;
			const bytes = new Uint8Array(n).fill(at % 253);
			port.postMessage(bytes, [bytes.buffer]);
			transfers.push(bytes.byteLength);
		};
		port.postMessage({ protocol, mime, size });
	});
	t.after(() => {
		for (const port of ports) port.close();
	});
	return { fetch, pulls, transfers, ports };
}
test("reject out-of-scope requests before negotiation", async () => {
	for (const owner of ["frame", "frame?other"]) {
		const fetch = scope(() => assert.fail(), owner);
		assert.equal(fetch({ path: "other" }), undefined);
		for (const input of [
			{ path: "item/wrong" },
			{ destination: "document" },
			{ method: "POST" },
			{ clientId: "other" },
			{ signal: AbortSignal.abort() },
			...(owner === "frame" ? [] : [{}]),
		])
			assert.equal((await fetch(input)).status, 410);
	}
});
test("reject invalid schema, media type and byte length", async (t) => {
	for (const a of [
		{ size: 0 },
		{ size: -1 },
		{ size: 1.25 },
		{ size: Infinity },
		{ mime: "text/html" },
		{ protocol: "pi-audio/2" },
	]) {
		const { fetch, pulls } = source(t, a);
		assert.equal((await fetch()).status, 410);
		assert.deepEqual(pulls, []);
	}
});
test("only pull on reader demand, transfer bounded chunks, reject invalid ranges", async (t) => {
	const { fetch, pulls, transfers } = source(t);
	for (const range of ["bytes=-", "bytes=8-3", "bytes=5000000-", "bytes=0-1,5-9"])
		assert.equal((await fetch({ range })).status, 416);
	const r = await fetch({ range: `bytes=37-${page + 41}` });
	assert.equal(r.status, 206);
	assert.equal(r.headers.get("Content-Range"), `bytes 37-${page + 41}/${page * 4}`);
	assert.equal(r.headers.get("Cache-Control"), "no-store");
	const reader = r.body.getReader();
	await delay(5);
	assert.deepEqual(pulls, []);
	assert.equal((await reader.read()).value.length, page);
	await delay(5);
	assert.deepEqual(pulls, [[37, page]]);
	assert.equal((await reader.read()).value.length, 5);
	assert.deepEqual(pulls, [
		[37, page],
		[page + 37, 5],
	]);
	assert.deepEqual(transfers, [0, 0]);
	assert((await reader.read()).done);
});
test("revoke while paused between pulls and on reader cancel", { timeout: 2000 }, async (t) => {
	const { fetch, ports, pulls } = source(t);
	const r = await fetch();
	const reader = r.body.getReader();
	await reader.read();
	ports[0].postMessage(null);
	ports[0].close();
	await delay(20);
	await assert.rejects(reader.read());
	assert.equal(pulls.length, 1);
	const other = (await fetch()).body.getReader();
	const stop = new Promise((ok) => {
		ports[1].onmessage = (e) => ok(e.data);
	});
	await other.cancel();
	assert.equal(await stop, null);
});
test("metadata tail probe can complete behind credit-blocked prefetch", { timeout: 2000 }, async () => {
	const size = 3840044;
	let reads = 0;
	const budget = new RangeBudget({
		size,
		mime: "audio/wav",
		async read(_, n) {
			reads++;
			return new Uint8Array(n);
		},
	});
	const ctl = new AbortController();
	for (let i = 0; i < 8; i++) await budget.read(i * page, page, ctl.signal);
	const waiting = assert.rejects(budget.read(8 * page, page, ctl.signal));
	const probe = await budget.read(size - 6188, 6188, ctl.signal);
	assert.equal(probe.length, 6188);
	assert.equal(reads, 9);
	ctl.abort();
	await waiting;
	assert.equal(reads, 9);
});
test("lazy size, slicing borrowed backing buffers and late cancellation", async () => {
	const bytes = new Uint8Array([1, 2, 3, 4, 5]);
	const ctl = new AbortController();
	const budget = new RangeBudget({
		size: 0,
		mime: "audio/wav",
		async length() {
			return 5;
		},
		async read(at, n) {
			if (at === 0) ctl.abort();
			return bytes.subarray(at, at + n);
		},
	});
	assert.equal(await budget.size(ctl.signal), 5);
	const slice = await budget.read(1, 3, ctl.signal);
	assert.equal(slice.buffer.byteLength, 3);
	assert.deepEqual([...structuredClone(slice, { transfer: [slice.buffer] })], [2, 3, 4]);
	assert.equal(bytes.length, 5);
	await assert.rejects(budget.read(0, 1, ctl.signal));
});

test("each partial response completes before a stalled prefetch can spend the seek credit", async (t) => {
	const size = page * 10 + 13;
	const { fetch, pulls } = source(t, { size });
	const full = await fetch();
	assert.equal(full.status, 200);
	assert.equal(full.headers.get("Content-Length"), String(size));
	await full.body.cancel();
	for (const [start, stop] of [
		[0, page * 4],
		[page * 4, page * 8],
		[page * 8, size],
	]) {
		const r = await fetch({ range: `bytes=${start}-` });
		assert.equal(r.status, 206);
		assert.equal(r.headers.get("Content-Range"), `bytes ${start}-${stop - 1}/${size}`);
		assert.equal(r.headers.get("Content-Length"), String(stop - start));
		const bytes = await r.arrayBuffer();
		assert.equal(bytes.byteLength, stop - start);
	}
	assert.deepEqual(
		pulls,
		Array.from({ length: 11 }, (_, i) => [i * page, Math.min(page, size - i * page)]),
	);
	const bounded = await fetch({ range: `bytes=512-${size - 1}` });
	assert.equal(bounded.headers.get("Content-Range"), `bytes 512-${512 + page * 4 - 1}/${size}`);
	await bounded.body.cancel();
});
