import { readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const port = process.env.WB_TEST_PORT;
if (!port || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
	throw new Error(
		"Set WB_TEST_PORT to a disposable studio. This benchmark edits its scene.",
	);
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({
	headless: true,
	args: ["--mute-audio", "--enable-unsafe-swiftshader"],
});
try {
	const page = await browser.newPage({
		viewport: { width: 1440, height: 900 },
	});
	await page.goto(origin);
	const canvas = page.locator("canvas");
	async function ready(rev) {
		await canvas.waitFor();
		await page.waitForFunction((rev) => {
			const canvas = document.querySelector("canvas");
			return (
				canvas?.dataset.revision === String(rev) &&
				canvas.getAttribute("aria-busy") === "false"
			);
		}, rev);
	}
	async function post(change) {
		const current = await (
			await page.request.get(`${origin}/api/scene`)
		).json();
		const response = await page.request.post(`${origin}/api/edit`, {
			data: { baseRevision: current.revision, actor: "web", change },
		});
		if (!response.ok()) throw Error(await response.text());
		return response.json();
	}
	await post({ type: "new" });
	for (const [name, field, a, b] of [
		["plate", "bore", 4, 5],
		["tray", "wall", 3, 4],
		["stand", "angle", 15, 18],
	]) {
		const source = await readFile(`examples/${name}.forma`, "utf8");
		const scene = await post({ type: "replace", source });
		let revision = scene.revision;
		await ready(revision);
		const input = page.getByLabel(field, { exact: true });
		const timings = [];
		for (let i = 0; i < 30; i++) {
			const next = revision + 1;
			await input.fill(String(i % 2 === 0 ? b : a));
			await page.evaluate(
				({ next, field }) => {
					const canvas = document.querySelector("canvas");
					window.wbTiming = new Promise((resolve, reject) => {
						const listener = (e) => {
							if (e.key === "Enter" && e.target?.id === `field-${field}`)
								begin = performance.now();
						};
						let begin = 0;
						const timer = setTimeout(() => {
							cleanup();
							reject(new Error(`No render of r${next}`));
						}, 16000);
						const obs = new MutationObserver(() => {
							if (canvas.dataset.revision === String(next)) {
								cleanup();
								if (begin > 0) resolve(performance.now() - begin);
								else reject(new Error("No keydown"));
							}
						});
						function cleanup() {
							clearTimeout(timer);
							obs.disconnect();
							window.removeEventListener("keydown", listener, true);
						}
						window.addEventListener("keydown", listener, true);
						obs.observe(canvas, {
							attributes: true,
							attributeFilter: ["data-revision"],
						});
					});
				},
				{ next, field },
			);
			await input.press("Enter");
			timings.push(await page.evaluate(() => window.wbTiming));
			revision = next;
			await ready(revision);
		}
		const sorted = timings.toSorted((a, b) => a - b);
		console.log(
			JSON.stringify({
				name,
				n: timings.length,
				median: Math.round((sorted[14] + sorted[15]) / 2),
				p95: Math.round(sorted[28]),
				max: Math.round(sorted[29]),
				timings: timings.map(Math.round),
			}),
		);
	}
} finally {
	await browser.close();
}
