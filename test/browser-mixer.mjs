const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const { build } = await import(process.env.ESBUILD_MODULE || "esbuild");
const browser = await chromium.launch({
	executablePath: process.env.CHROMIUM_BIN,
	args: ["--mute-audio", "--autoplay-policy=user-gesture-required"],
});
try {
	const js = (
		await build({
			bundle: true,
			write: false,
			logLevel: "silent",
			format: "iife",
			globalName: "kit",
			entryPoints: [`${process.argv[2] || "."}/participants.ts`],
		})
	).outputFiles[0].text;
	const page = await browser.newPage();
	await page.route("**/*", (r) => r.abort());
	await page.setContent("<button>activate test</button>");
	await page.addScriptTag({ content: js });
	await page.evaluate(() => {
		const check = (value, text) => {
			if (!value) throw Error(text);
		};
		window.run = new Promise((resolve, reject) => {
			document.querySelector("button").onclick = async (e) => {
				try {
					const wait = (ms) => new Promise((r) => setTimeout(r, ms));
					const clients = [0, 1].map(() => ({
						grant: new AbortController(),
						permission() {
							return this.grant.signal;
						},
						ready(l) {
							this.lease = l;
						},
						closed() {
							this.closedCount++;
						},
						closedCount: 0,
					}));
					const pool = kit.createPlaybackParticipants(() => clients),
						h = pool.begin();
					check(h && e.isTrusted, "activation");
					const context = new AudioContext({ sampleRate: 48000 });
					const probes = [];
					const connect = GainNode.prototype.connect;
					GainNode.prototype.connect = function (target, ...args) {
						if (target === context.destination) {
							const probe = context.createAnalyser();
							probe.fftSize = 512;
							connect.call(this, probe);
							probes.push(probe);
						}
						return connect.call(this, target, ...args);
					};
					h.attach(context);
					const [a, b] = clients.map((c) => c.lease);
					check(a && b, "attached");
					const pcm = new Float32Array(96000).fill(0.25);
					const x = a.source([pcm], 48000),
						y = b.source([pcm], 48000);
					pcm.fill(0);
					const t = a.now().frame + 4800;
					check(
						!x.start(b.at(t)) && x.gain(0.5) && y.gain(0.25) && x.start(a.at(t)) && y.start(b.at(t)),
						"schedule",
					);
					const sample = () =>
						probes.map((p) => {
							const d = new Float32Array(512);
							p.getFloatTimeDomainData(d);
							return Math.max(...d);
						});
					for (let i = 0; i < 100 && context.currentTime < t / 48000 + 0.1; i++) await wait(20);
					const active = sample();
					check(
						active[0] === 0.125 && active[1] === 0.0625,
						"measured amplitude " +
							active +
							" " +
							context.state +
							" " +
							context.currentTime +
							" " +
							x.active +
							" " +
							y.active +
							" " +
							t,
					);
					clients[0].grant.abort();
					check(!x.active && y.active && clients[0].closedCount === 1, "isolation");
					await wait(100);
					const single = sample();
					check(single[0] === 0 && single[1] === 0.0625, `single ${single}`);
					await context.suspend();
					await wait(45);
					check(!y.active && !b.now() && clients[1].closedCount === 1, "suspend");
					await context.resume();
					await wait(40);
					check(!b.now(), "stale");
					pool.dispose();
					await context.close();
					resolve({ active, single, closure: clients.map((c) => c.closedCount) });
				} catch (e) {
					reject(e);
				}
			};
		});
	});
	await page.click("button");
	console.log(await page.evaluate(() => window.run));
} finally {
	await browser.close();
}
