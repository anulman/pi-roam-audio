export type StreamHello = { protocol: "pi-audio/1"; key: string };
export type StreamInfo = { protocol: "pi-audio/1"; size: number; mime: string };
export type Pull = [offset: number, length: number];

interface Client {
	url: string;
	postMessage(message: StreamHello, ports: MessagePort[]): void;
}
interface RequestEvent extends Event {
	request: Request;
	clientId: string;
	respondWith(value: Promise<Response>): void;
}
interface Activation extends Event {
	waitUntil(value: Promise<void>): void;
}
interface WorkerScope {
	clients: { claim(): Promise<void>; get(id: string): Promise<Client | undefined> };
	addEventListener(name: "fetch", listener: (e: RequestEvent) => void): void;
	addEventListener(name: "activate", listener: (e: Activation) => void): void;
}

// Served as a standalone script. All state belongs to the requesting frame, not the worker.
export function serve(scope: WorkerScope) {
	const base = new URL("./", location.href).href;
	scope.addEventListener("activate", (event) => event.waitUntil(scope.clients.claim()));
	scope.addEventListener("fetch", (event) => {
		const { request, clientId } = event;
		if (!request.url.startsWith(`${base}item/`)) return;
		event.respondWith(answer(request, clientId).catch(() => new Response(null, { status: 410 })));
	});
	async function answer(request: Request, id: string) {
		const path = request.url.slice(base.length);
		request.signal.throwIfAborted();
		if (!id || request.method !== "GET" || request.destination !== "audio" || !/^item\/[0-9a-f-]{36}$/.test(path))
			throw Error();
		const client = await scope.clients.get(id);
		if (client?.url !== `${base}frame`) throw Error();
		request.signal.throwIfAborted();
		const { port1, port2 } = new MessageChannel();
		let closed = false;
		let cancel: (() => void) | undefined;
		function stop() {
			if (closed) return;
			closed = true;
			request.signal.removeEventListener("abort", stop);
			cancel?.();
			port1.postMessage(null);
			port1.close();
		}
		port1.onmessageerror = stop;
		request.signal.addEventListener("abort", stop, { once: true });
		function reply(ms?: number) {
			return new Promise<unknown>((resolve, reject) => {
				if (closed) return reject(Error());
				const timer = ms ? setTimeout(stop, ms) : undefined;
				cancel = () => {
					clearTimeout(timer);
					reject(Error());
				};
				port1.onmessage = (e) => {
					clearTimeout(timer);
					port1.onmessage = stop;
					cancel = undefined;
					resolve(e.data);
				};
			});
		}
		try {
			client.postMessage({ protocol: "pi-audio/1", key: path }, [port2]);
			const info = (await reply(30000)) as Partial<StreamInfo> | null;
			if (
				info?.protocol !== "pi-audio/1" ||
				typeof info.mime !== "string" ||
				!/^audio\/(mpeg|mp4|ogg|wav|flac|aac|aiff)$/.test(info.mime)
			)
				throw Error();
			const { size, mime } = info;
			if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw Error();
			const range = request.headers.get("Range");
			const parts = range?.match(/^bytes=(\d+)-(\d*)$/);
			let at = parts ? Number(parts[1]) : 0;
			// End long range responses so a paused seek can reopen at its new offset before old prefetch drains the budget.
			const end = parts
				? Math.min(size - 1, parts[2] ? Number(parts[2]) : size - 1, at + 1024 * 1024 - 1)
				: size - 1;
			if ((range && !parts) || !Number.isSafeInteger(at) || end < at) {
				stop();
				return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
			}
			const headers = new Headers({
				"Content-Type": mime,
				"X-Content-Type-Options": "nosniff",
				"Cross-Origin-Resource-Policy": "same-origin",
				"Content-Length": String(end - at + 1),
				"Accept-Ranges": "bytes",
				"Cache-Control": "no-store",
			});
			if (parts) headers.set("Content-Range", `bytes ${at}-${end}/${size}`);
			const body = new ReadableStream<Uint8Array>(
				{
					async pull(c) {
						try {
							if (closed) throw Error();
							const n = Math.min(262144, end - at + 1);
							port1.postMessage([at, n] satisfies Pull);
							const bytes = await reply();
							if (closed || !(bytes instanceof Uint8Array) || bytes.length !== n) throw Error();
							c.enqueue(bytes);
							at += n;
							if (at > end) {
								stop();
								c.close();
							}
						} catch {
							stop();
							c.error(Error());
						}
					},
					cancel: stop,
				},
				{ highWaterMark: 0 },
			);
			return new Response(body, { headers, status: parts ? 206 : 200 });
		} catch {
			stop();
			throw Error();
		}
	}
}
