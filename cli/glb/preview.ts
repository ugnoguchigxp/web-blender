import { join } from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import type { Bounds, PreviewControls } from "./preview-entry";

const width = 640;
const height = 520;
const origin = "http://127.0.0.1";
const html = `<!doctype html>
<html lang="ja"><meta charset="utf-8">
<style>
  * { box-sizing: border-box }
  body { margin: 0; background: #262932; color: #f4f5f6; font: 16px system-ui }
  header { height: 40px; padding: 9px 14px }
  canvas { display: block; width: 100vw; height: calc(100vh - 40px) }
</style>
<header></header><canvas></canvas><script type="module" src="/preview.js"></script>
</html>`;

export async function compareGlbs(
	before: Buffer,
	after: Buffer,
	controls: PreviewControls,
) {
	const bundle = await Bun.build({
		entrypoints: [join(import.meta.dir, "preview-entry.ts")],
		target: "browser",
	});
	const entry = bundle.outputs[0];
	if (!bundle.success || !entry) throw Error("プレビューをビルドできません。");
	const script = await entry.text();
	const browser = await chromium
		.launch({
			channel: process.platform === "darwin" ? "chromium" : undefined,
			headless: true,
			args:
				process.platform === "darwin"
					? ["--use-angle=metal"]
					: ["--enable-unsafe-swiftshader"],
		})
		.catch((error: unknown) => {
			throw Error(
				"Chromium を起動できません。bun x playwright install chromium を実行してください。",
				{ cause: error },
			);
		});
	try {
		const page = await browser.newPage({
			viewport: { width, height },
			reducedMotion: "reduce",
		});
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});
		await page.route("**/*", (route) => {
			const url = new URL(route.request().url());
			if (url.origin !== origin) return route.abort();
			switch (url.pathname) {
				case "/":
					return route.fulfill({ contentType: "text/html", body: html });
				case "/preview.js":
					return route.fulfill({
						contentType: "text/javascript",
						body: script,
					});
				case "/before.glb":
					return route.fulfill({
						contentType: "model/gltf-binary",
						body: before,
					});
				case "/after.glb":
					return route.fulfill({
						contentType: "model/gltf-binary",
						body: after,
					});
				case "/favicon.ico":
					return route.fulfill({ status: 204 });
				default:
					return route.abort();
			}
		});
		const pictures: Buffer[] = [];
		let reference: Bounds | undefined;
		for (const name of ["before", "after"] as const) {
			await page.goto(origin);
			await page.waitForFunction(() => !!window.drawGlb);
			reference = await page.evaluate(
				({ name, controls, reference }) =>
					window.drawGlb(name, controls, reference),
				{ name, controls, reference },
			);
			pictures.push(await page.screenshot());
		}
		if (errors.length)
			throw Error(`比較画像を描画できませんでした。\n${errors.join("\n")}`);
		return sharp({
			create: { width: width * 2, height, channels: 3, background: "#262932" },
		})
			.composite(
				pictures.map((input, index) => ({
					input,
					left: width * index,
					top: 0,
				})),
			)
			.png()
			.toBuffer();
	} finally {
		await browser.close();
	}
}
