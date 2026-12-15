// Chromium drives the production bundle. Route HTTP requests to the same Hono
// app in-process and relay scene notifications without opening a network port.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { createApp } from "../api/app/hono";
import { createDbRuntime } from "../api/db";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";
import { sha } from "../api/modules/print/formats";
import { studio } from "../api/modules/scene/service";
import { localAddress } from "../shared/origin";
import type { PrintFile } from "../shared/schemas/print";
import type { Signal } from "../shared/schemas/scene";

const { origin } = localAddress();
const dir = await mkdtemp(join(tmpdir(), "wb-print-"));
const env = { databaseUrl: join(dir, "test.sqlite") };
await runSqliteMigrations(env);
const db = createDbRuntime(env);
const source =
	'units("mm")\nbody = box(8,10,20,z0=0) | add(box(40,10,4,z0=20))\n';
const scene = await studio(db.client, source, {
	model: "fixture",
	suggest: async ({ request }) => ({
		change: request.parent
			? { type: "color", part: "body", hex: "#00aa99" }
			: { type: "createProject", source, title: "T" },
		expectations: [],
	}),
});
const app = createApp(scene, origin);
const browser = await chromium.launch({
	headless: true,
	args: ["--mute-audio", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({
	viewport: { width: 1366, height: 980 },
	acceptDownloads: true,
});
page.setDefaultTimeout(15000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => {
	Object.defineProperty(window, "EventSource", {
		value: class {
			onmessage?: (event: MessageEvent) => void;
			relay = (e: Event) => this.onmessage?.(e as MessageEvent);
			constructor() {
				window.addEventListener("studio-signal", this.relay);
			}
			close() {
				window.removeEventListener("studio-signal", this.relay);
			}
		},
	});
});
const emit = async (signal: Signal) =>
	page
		.evaluate(
			(v) =>
				window.dispatchEvent(
					new MessageEvent("studio-signal", { data: JSON.stringify(v) }),
				),
			signal,
		)
		.catch(() => {});
const off = scene.subscribe(emit);
await page.route("**/*", async (route) => {
	const req = route.request();
	assert.equal(new URL(req.url()).origin, origin);
	const response = await app.request(req.url(), {
		method: req.method(),
		headers: req.headers(),
		body: req.postData() ?? undefined,
	});
	const body = Buffer.from(await response.arrayBuffer());
	await route.fulfill({
		status: response.status,
		headers: Object.fromEntries(response.headers),
		body,
	});
});
const button = (name: string, exact = true) =>
	page.getByRole("button", { name, exact });
try {
	const first = scene.saved(1);
	await page.goto(origin);
	await button("作品ライブラリ").click();
	await button("3D プリント · 姿勢を検査").click();
	await button("印刷姿勢を検査").click();
	await button("+Z", false).click();
	const dialog = page.getByRole("dialog");
	await page.getByText("316", { exact: true }).waitFor();
	await button("第 101 層", false).last().click();
	await page.waitForFunction(() =>
		document.querySelector(".printPreview canvas")?.getAttribute("width"),
	);
	assert(!(await dialog.textContent())?.includes("読み込めません"));
	await button("使用時").click();
	await button("印刷時").click();
	await button("-Z", false).click();
	await button("選んだ姿勢で 3MF・STL を作成").click();
	const row = scene.printing.list(1)[0];
	assert(row);
	for (const name of ["unit01.3mf", "unit01.stl", "print.json"]) {
		const dl = page.waitForEvent("download");
		await page.getByRole("link", { name }).click();
		const downloaded = await dl;
		const data = await Bun.file(await downloaded.path()).bytes();
		const entry: PrintFile | undefined = scene.printing
			.get(row.runId)
			.selections[0]?.files.find((f) => f.id === name);
		assert.equal(sha(data), entry?.sha256);
		assert.equal(downloaded.suggestedFilename(), entry?.filename);
	}
	assert.deepEqual(first, scene.saved(1));
	assert.equal(scene.read().revision, 1);
	await page.goto(
		`${origin}/?sceneId=${scene.sceneId}&project=1&revision=1&print=${row.runId}`,
	);
	await page.getByRole("link", { name: "print.json" }).waitFor();
	await page.setViewportSize({ width: 390, height: 844 });
	assert(await dialog.evaluate((el) => el.clientWidth === el.scrollWidth));
	await page.setViewportSize({ width: 1366, height: 980 });
	await page.goto(origin);
	await button("AI と変更候補").click();
	await page.getByLabel("依頼先").selectOption("new");
	await page.getByLabel("3D プリント条件を指定").check();
	for (const prompt of ["Tの形を印刷用に", "緑色に"]) {
		await page.locator("#assistant-prompt").fill(prompt);
		await button("候補を作る").click();
		await page.getByText(prompt, { exact: true }).waitFor();
		await button("印刷姿勢を比較", false).click();
		await button("閉じる").click();
	}
	assert.equal(scene.read().revision, 1);
	await button("採用").click();
	await page.getByTestId("revision").filter({ hasText: "r2" }).waitFor();
	assert.equal(scene.read().revision, 2);
	assert.equal(scene.read().report.print?.units[0]?.preferred, "-Z");
	assert.equal(scene.printing.list(2).length, 1);
	assert.deepEqual(errors, []);
	console.log(
		"Chromium verified the print preview, three downloads, history, draft edit and adoption.",
	);
} finally {
	off();
	await browser.close();
	await scene.printing.close();
	await scene.candidates.close();
	await db.close();
	await rm(dir, { recursive: true, force: true });
}
