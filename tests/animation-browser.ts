// Chromium drives the production bundle. Route HTTP requests to the same Hono
// app in-process and relay scene notifications without opening a network port.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createApp } from "../api/app/hono";
import { createDbRuntime } from "../api/db";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";
import { studio } from "../api/modules/scene/service";
import { localAddress } from "../shared/origin";
import type { Signal } from "../shared/schemas/scene";

import { animationFixture, cues } from "./animation-fixture";

function voiceSample() {
	// Two seconds of mono PCM with a quiet tail. Chromium is muted externally.
	const rate = 16000;
	const pcm = Buffer.alloc(rate * 4);
	for (let i = 0; i < rate; i++)
		pcm.writeInt16LE(
			Math.round(6500 * Math.sin((2 * Math.PI * 440 * i) / rate)),
			2 * i,
		);
	const wav = Buffer.alloc(44);
	wav.write("RIFF");
	wav.writeUInt32LE(36 + pcm.length, 4);
	wav.write("WAVEfmt ", 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(rate, 24);
	wav.writeUInt32LE(rate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write("data", 36);
	wav.writeUInt32LE(pcm.length, 40);
	return {
		name: "test.wav",
		mimeType: "audio/wav",
		buffer: Buffer.concat([wav, pcm]),
	};
}

const { origin } = localAddress();
const dir = await mkdtemp(join(tmpdir(), "wb-motion-"));
const env = { databaseUrl: join(dir, "test.sqlite") };
await runSqliteMigrations(env);
const db = createDbRuntime(env);
const source =
	'units("mm")\nbody = box(8,10,20,z0=0) | add(box(40,10,4,z0=20))\n';
const scene = await studio(db.client, source, {
	model: "fixture",
	suggest: async () => ({
		change: { type: "color", part: "body", hex: "#00aa99" },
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
const editor = page.locator("canvas[data-revision]");
const mode = page.getByRole("dialog", { name: "アニメーション" });
const surface = mode.getByLabel("アニメーションのプレビュー");
const input = mode.getByLabel("GLB と対応表を選択");
const { bytes, profile } = animationFixture();
const model = {
	name: "turn.glb",
	mimeType: "model/gltf-binary",
	buffer: bytes,
};
const mapping = {
	name: "turn.controls.json",
	mimeType: "application/json",
	buffer: Buffer.from(JSON.stringify(profile)),
};
try {
	await page.goto(origin);
	await expect(editor).toHaveAttribute("data-revision", "1");
	await button("スクリプト").click();
	await page.getByLabel("Forma-Pipe").fill(`${source}# local draft`);
	await button("閉じる").click();
	await button("回転").click();
	await button("表示を切り替える ・ body").click();
	await button("AI と変更候補").click();
	const prompt = page.locator("#assistant-prompt");
	await prompt.fill("緑色に変更");
	await button("候補を作る").click();
	await expect(editor).toHaveAttribute("data-candidate", /.+/);
	const overlay = await editor.getAttribute("data-candidate");
	await prompt.fill("未送信");
	const initial = scene.read();
	const writes: string[] = [];
	page.on("request", (r) => {
		if (r.method() !== "GET") writes.push(r.url());
	});
	await button("アニメーション").focus();
	await page.keyboard.press("Enter");
	await expect(mode).toContainText("静止モデル");
	await expect(button("再生")).toHaveCount(0);
	await input.setInputFiles([model, mapping]);
	await expect(button("顔")).toBeVisible();
	await surface.focus();
	await page.keyboard.press("g");
	await page.keyboard.press("ArrowRight");
	await expect(mode).toContainText("0.04 / 1.00");
	await mode.getByLabel("再生速度").selectOption("0.25");
	await button("ループ").click();
	await button("再生").click();
	await expect(button("一時停止")).toBeVisible();
	await button("手動").click();
	const time = await mode
		.getByRole("button", { name: /秒のクリップに戻る/ })
		.textContent();
	const stopped = time?.match(/[0-9]+\.[0-9]{2}/)?.[0];
	assert(stopped);
	await mode.getByLabel("左右の値").fill("-22");
	await mode.getByLabel("開きの値").fill("0.75");
	await expect(mode).toContainText("-22.00°");
	await button("クリップ").click();
	await expect(mode.locator(".motionTime b")).toHaveText(stopped);
	await mode.getByLabel("再生クリップ").selectOption("1");
	await expect(mode).toContainText("0.00 / 1.00");
	await expect(button("ループ")).toHaveAttribute("aria-pressed", "false");
	await button("1コマ進む").click();
	await input.setInputFiles({ ...model, buffer: Buffer.from("invalid") });
	await expect(mode.getByRole("alert")).toContainText("GLB 2.0");
	await expect(mode).toContainText("0.04 / 1.00");
	await mode.getByLabel("対応表の JSON を選択").setInputFiles({
		...mapping,
		buffer: Buffer.from(JSON.stringify({ ...profile, sha256: "0".repeat(64) })),
	});
	await expect(mode.getByRole("alert")).toContainText("一致しません");
	await expect(button("顔")).toBeVisible();
	await button("エラーを閉じる").click();
	const embedded = {
		...model,
		name: "expressions.glb",
		buffer: animationFixture({
			controls: {
				version: 1,
				focus: profile.focus,
				motions: cues,
				expressionNodes: [1],
				inputs: profile.inputs.map((v) =>
					v.id === "ParamEyeLOpen" ? { ...v, id: "ParamMouthOpenY" } : v,
				),
			},
		}).bytes,
	};
	await input.setInputFiles(embedded);
	const picker = mode.getByRole("group", { name: "モーション一覧" });
	await expect(picker.getByRole("button")).toHaveText(["待機", "喜び"]);
	await expect(button("感情")).toHaveCount(0);
	await expect(button("基本動作")).toHaveCount(0);
	await expect(button("待機")).toHaveAttribute("aria-pressed", "true");
	const idle = mode.getByLabel("自動で待機");
	const status = mode.locator(".motionNotice");
	await expect(idle).toBeChecked();
	await expect(status).toContainText("待機");
	await expect(button("一時停止")).toBeVisible();
	const fade = mode.getByLabel("移行時間");
	await fade.fill("0.3");
	await expect(fade).toHaveAttribute("aria-valuetext", "0.30 秒");
	await button("喜び").click();
	await expect(button("喜び")).toHaveAttribute("aria-pressed", "true");
	await expect(button("待機")).toHaveAttribute("aria-pressed", "false");
	await expect(status).toContainText("喜び");
	await expect(status).toContainText("待機");
	await button("静止").click();
	await expect(idle).not.toBeChecked();
	await expect(mode.locator(".motionTime b")).toHaveText("0.00");
	await mode.getByLabel("口パク用の音声ファイル").setInputFiles(voiceSample());
	const audio = mode.locator("audio");
	const meter = mode.locator("meter");
	await audio.evaluate((a: HTMLAudioElement) => a.play());
	await expect
		.poll(() => meter.evaluate((m: HTMLMeterElement) => m.value))
		.toBeGreaterThan(0.2);
	await expect
		.poll(() => audio.evaluate((a: HTMLAudioElement) => a.ended))
		.toBe(true);
	await expect(meter).toHaveJSProperty("value", 0);
	await button("音声を外す").click();
	await expect(audio).toHaveCount(0);
	await input.setInputFiles({
		...embedded,
		name: "layers.glb",
		buffer: animationFixture({
			controls: {
				...profile,
				expressionNodes: [1],
				motions: [
					{ ...cues[0], clip: "Blink" },
					{ ...cues[1], clip: "Turn" },
				],
			},
		}).bytes,
	});
	await expect(mode).toContainText("layers.glb");
	await button("静止").click();
	await button("喜び").click();
	await button("一時停止").click();
	await mode.getByLabel("表情の強さ").fill("50");
	await mode.getByLabel("身振りの大きさ").fill("70");
	await expect(mode.getByLabel("表情の強さ")).toHaveValue("50");
	await expect(mode.getByLabel("身振りの大きさ")).toHaveValue("70");
	await page.emulateMedia({ reducedMotion: "reduce" });
	await input.setInputFiles({ ...embedded, name: "reduced.glb" });
	await expect(mode).toContainText("reduced.glb");
	await expect(idle).not.toBeChecked();
	await expect(button("再生")).toBeVisible();
	await idle.check();
	await expect(button("一時停止")).toBeVisible();
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.keyboard.press("Escape");
	await expect(mode).toHaveCount(0);
	await expect(prompt).toHaveValue("未送信");
	await expect(editor).toHaveAttribute("data-candidate", overlay ?? "");
	await expect(button("回転")).toHaveAttribute("aria-pressed", "true");
	await expect(button("表示を切り替える ・ body")).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	await button("スクリプト").click();
	await expect(page.getByLabel("Forma-Pipe")).toHaveValue(/# local draft/);
	await button("閉じる").click();
	assert.deepEqual(scene.read(), initial);
	for (const width of [1280, 768, 390, 320]) {
		await page.setViewportSize({ width, height: 780 });
		await expect(button("アニメーション")).toBeInViewport({ ratio: 1 });
		await button("アニメーション").click();
		await expect(mode).toContainText("静止モデル");
		await input.setInputFiles(model);
		await expect(button("再生")).toBeInViewport({ ratio: 1 });
		await button("手動").click();
		await expect(mode.getByLabel("Lid / Closeの値")).toBeVisible();
		await expect(surface).toBeInViewport({ ratio: 1 });
		assert(await mode.evaluate((el) => el.scrollWidth === el.clientWidth));
		await button("モデリングに戻る").click();
	}
	await button("アニメーション").click();
	await expect(mode).toContainText("保存版 r1");
	await scene.edit({
		actor: "web",
		baseRevision: 1,
		change: { type: "add", shape: "box" },
		expectations: [],
	});
	await expect(button("最新版 r2 を開く")).toBeVisible();
	await expect(mode).toContainText("保存版 r1");
	await button("最新版 r2 を開く").click();
	await expect(mode).toContainText("保存版 r2");
	await button("モデリングに戻る").click();
	await expect(editor).toHaveAttribute("data-revision", "2");
	// A library link plays the selected revision without switching the editor.
	await page.setViewportSize({ width: 1366, height: 980 });
	page.on("dialog", (dialog) => dialog.accept());
	const link = `${origin}/?sceneId=${scene.sceneId}&project=${initial.projectId}&revision=1&mode=animation`;
	await page.goto(link);
	await expect(mode).toContainText("保存版 r1");
	await expect(editor).toHaveCount(0);
	await button("作品一覧に戻る").click();
	await expect(page.getByLabel("保存版", { exact: true })).toHaveValue("1");
	const open = page.getByRole("link", { name: "アニメーションで開く" });
	const href = new URL((await open.getAttribute("href")) ?? "", origin);
	for (const [key, value] of new URL(link).searchParams)
		assert.equal(href.searchParams.get(key), value);
	href.searchParams.set("project", String(initial.projectId + 1));
	await page.goto(href.href);
	await expect(
		page.getByText("作品と保存版が一致しません", { exact: false }),
	).toBeVisible();
	await expect(mode).toHaveCount(0);
	assert.equal(scene.read().revision, 2);
	assert.deepEqual(writes, []);
	assert.deepEqual(errors, []);
	console.log(
		"Chromium verified the animation viewer, editor state, layouts and revision changes.",
	);
} finally {
	off();
	await browser.close();
	await scene.printing.close();
	await scene.candidates.close();
	await db.close();
	await rm(dir, { recursive: true, force: true });
}
