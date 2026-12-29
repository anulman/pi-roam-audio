import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const { build } = await import(process.env.ESBUILD_MODULE || "esbuild");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, args: ["--mute-audio"] });
try {
	const page = await browser.newPage();
	await page.route("**/*", (r) => r.abort());
	const bundle = await build({
		entryPoints: ["lease.ts"],
		format: "iife",
		globalName: "kit",
		bundle: true,
		write: false,
	});
	await page.addScriptTag({ content: bundle.outputFiles[0].text });
	for (const sampleRate of [44100, 48000]) {
		const result = await page.evaluate(async (rate) => {
			const rendered = new OfflineAudioContext(2, 4 * 48000, 48000);
			const context = Object.assign(new EventTarget(), {
				destination: rendered.destination,
				sampleRate: rendered.sampleRate,
				state: "running",
				currentTime: 0,
				createBuffer: rendered.createBuffer.bind(rendered),
				createGain: rendered.createGain.bind(rendered),
				createBufferSource: rendered.createBufferSource.bind(rendered),
			});
			const frames = rate * 3 + rate / 4;
			const pulls = [];
			const source = {
				sampleRate: rate,
				channels: 2,
				frames,
				async read(start, count) {
					pulls.push(start);
					return [new Float32Array(count).fill(0.125), new Float32Array(count).fill(-0.25)];
				},
			};
			const lease = window.kit.offerOutput(context, { closed() {} }, { decoding: false }, () => {});
			const track = await lease.output.stream(source, new AbortController().signal);
			const events = [];
			track.quiet(true);
			track.play(
				0,
				() => events.push("end"),
				() => events.push("interrupt"),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			const output = await rendered.startRendering();
			await new Promise((resolve) => setTimeout(resolve, 10));
			const samples = [0, 1].map((index) => {
				const plane = output.getChannelData(index);
				const expected = index === 0 ? 0.025 : -0.05;
				let gaps = 0,
					peak = 0;
				for (let i = 48000 / 2; i < 48000 * 3.27; i++) {
					const delta = Math.abs(plane[i] - expected);
					if (delta > 0.00001) gaps++;
					peak = Math.max(peak, delta);
				}
				return { gaps, peak, tail: plane[48000 * 3.3] };
			});
			lease.revoke();
			return { pulls, events, samples };
		}, sampleRate);
		console.log(sampleRate, result);
		assert.deepEqual(result.pulls, [0, sampleRate, sampleRate * 2, sampleRate * 3]);
		assert.deepEqual(result.events, ["end"]);
		for (const sample of result.samples) {
			assert.equal(sample.gaps, 0);
			assert.equal(sample.tail, 0);
		}
	}
} finally {
	await browser.close();
}
