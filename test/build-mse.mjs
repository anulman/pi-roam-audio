import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export async function bundle() {
	const result = await build({
		absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
		entryPoints: ["mse-worker.ts"],
		format: "iife",
		supported: { "template-literal": false },
		target: "es2022",
		bundle: true,
		minify: true,
		write: false,
	});
	return result.outputFiles[0].text;
}
if (import.meta.main) {
	await writeFile(
		new URL("../mse-script.ts", import.meta.url),
		`export const script = ${JSON.stringify(await bundle())};\n`,
	);
	execFileSync(
		process.execPath,
		[fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome")), "format", "--write", "mse-script.ts"],
		{ cwd: new URL("../", import.meta.url) },
	);
}
