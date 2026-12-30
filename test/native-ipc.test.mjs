import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { key, page, scope } from "./native-ipc-fixture.mjs";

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

for (const kind of ["short", "wrong type", "aborted"])
	test(`reject ${kind} reply to outstanding worker pull`, { timeout: 2000 }, async () => {
		const ctl = new AbortController();
		const fetch = scope((_, [port]) => {
			port.onmessage = ({ data }) => {
				if (!data) return port.close();
				const [, n] = data;
				if (kind === "aborted") ctl.abort();
				port.postMessage(kind === "wrong type" ? new ArrayBuffer(n) : new Uint8Array(kind === "short" ? n - 1 : n));
			};
			port.postMessage({ protocol: "pi-audio/1", size: 10, mime: "audio/flac" });
		});
		const response = await fetch({ signal: ctl.signal });
		await assert.rejects(response.body.getReader().read());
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
