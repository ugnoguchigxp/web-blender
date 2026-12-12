import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Scene } from "../shared/schemas/scene";

const port = process.env.WB_TEST_PORT;
if (!port || !/^\d+$/.test(port))
	throw new Error(
		"Set WB_TEST_PORT to a disposable studio. This test edits its scene.",
	);
const origin = `http://127.0.0.1:${port}`;
test.use({
	viewport: { width: 1440, height: 900 },
	launchOptions: { args: ["--mute-audio", "--enable-unsafe-swiftshader"] },
});
function cli(args: string[], input?: unknown, status = 0) {
	const p = spawnSync("bun", ["cli/wb.ts", ...args], {
		env: { ...process.env, WB_PORT: port },
		encoding: "utf8",
		input: input === undefined ? "" : JSON.stringify(input),
	});
	expect(p.status, p.stdout + p.stderr).toBe(status);
	return JSON.parse(p.stdout);
}
test("browser selection → CLI change → browser edit → conflict, rejected edit, restore and export", async ({
	page,
}) => {
	test.setTimeout(70000);
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	const scene = (): Scene => cli(["scene"]);
	const start = scene().revision;
	const startAt = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(start),
		"--expect",
		"examples/stand.json",
	]).revision;
	await page.goto(origin);
	const shown = async (rev: number) => {
		await expect(page.locator("canvas")).toHaveAttribute(
			"data-revision",
			String(rev),
			{ timeout: 12000 },
		);
	};
	const button = (name: string) =>
		page.getByRole("button", { name, exact: true });
	await shown(startAt);
	await expect(page.getByText("同期中")).toBeVisible();
	// Select from the mesh, not from an API response.
	await page.mouse.click(819, 404);
	await expect(page.locator(".partTitle")).toContainText("rest");
	const read = scene();
	expect(read.selected).toBe("rest");
	expect(read.revision).toBe(startAt);
	await button("スクリプト").click();
	const code = page.getByLabel("Forma-Pipe");
	await code.fill(`${read.source}\n# user draft`);
	const t = Date.now();
	const next = cli(["edit", "-", "--base", String(read.revision)], {
		type: "params",
		values: { angle: 22 },
	});
	await shown(next.revision);
	console.log("CLI launch to browser mesh loaded (ms)", Date.now() - t);
	await expect(code).toHaveValue(/# user draft/);
	await expect(button("検査して反映")).toBeDisabled();
	await button("閉じる").click();
	await button("スクリプト").click();
	await expect(code).toHaveValue(/# user draft/);
	page.once("dialog", (d) => void d.accept());
	await button("下書きを破棄").click();
	await expect(code).toHaveValue(next.source);
	await page.keyboard.press("Escape");
	await expect(code).toHaveCount(0);
	await expect(page.getByLabel("angle", { exact: true })).toHaveValue("22");
	const stale = cli(
		["edit", "-", "--base", String(read.revision)],
		{ type: "params", values: { angle: 35 } },
		3,
	);
	expect(stale.status).toBe(409);
	const declined = cli(
		[
			"edit",
			"-",
			"--base",
			String(next.revision),
			"--expect",
			"examples/stand.json",
		],
		{ type: "params", values: { angle: 0 } },
		1,
	);
	expect(declined.status).toBe(422);
	expect(scene().revision).toBe(next.revision);
	await expect(page.getByRole("alert")).toContainText("条件");
	await button("エラーを閉じる").click();
	const angle = page.getByLabel("angle", { exact: true });
	await angle.fill("18");
	await angle.press("Enter");
	await shown(startAt + 2);
	expect(scene().params.angle).toBe(18);
	await button("追加").click();
	await button("立方体").click();
	await shown(startAt + 3);
	expect(scene().selected).toBe("box1");
	await page
		.locator(".entry")
		.filter({ has: page.getByText(`r${startAt}`, { exact: true }) })
		.click();
	await button("復元する").click();
	await shown(startAt + 4);
	expect(scene().sourceHash).toBe(read.sourceHash);
	const temp = await mkdtemp(join(tmpdir(), "wb-export-"));
	try {
		const folder = join(temp, "result");
		cli(["export", folder, "--revision", String(startAt)]);
		const existing = cli(
			["export", folder, "--revision", String(startAt + 1)],
			undefined,
			2,
		);
		expect(existing.status).toBe(400);
		for (const ext of ["glb", "png"]) {
			const response = await page.request.get(
				`${origin}/api/revisions/${startAt}/${ext}`,
			);
			expect(await readFile(join(folder, `scene.${ext}`))).toEqual(
				await response.body(),
			);
		}
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
	await page.reload();
	await shown(startAt + 4);
	await expect(page.locator(".partTitle")).toContainText("base");
	await page.setViewportSize({ width: 390, height: 844 });
	await button("プロパティを開く").click();
	await expect(angle).toHaveValue("15");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
	expect(errors).toEqual([]);
});

test("drag the X handle, verify the measured delta from the CLI, then recover the initial scene", async ({
	page,
}) => {
	const before: Scene = cli(["scene"]);
	const { revision } = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(before.revision),
	]);
	await page.goto(origin);
	const canvas = page.locator("canvas");
	await expect(canvas).toHaveAttribute("data-revision", String(revision), {
		timeout: 12000,
	});
	await page.getByRole("button", { name: /^rest/ }).click();
	await expect(page.locator(".partTitle")).toContainText("rest");
	await page.getByRole("button", { name: "移動", exact: true }).click();
	await page.mouse.move(796, 461);
	await page.mouse.down();
	await page.mouse.move(849, 473, { steps: 8 });
	await page.mouse.up();
	await expect(canvas).toHaveAttribute("data-revision", String(revision + 1), {
		timeout: 10000,
	});
	const moved: Scene = cli(["scene"]);
	const rest = moved.report.parts.rest;
	expect(rest?.bbox_min[0]).toBeGreaterThan(-30);
	expect(rest?.bbox_min[1]).toBeCloseTo(4.204, 2);
	expect(rest?.bbox_min[2]).toBeCloseTo(6, 3);
	expect(moved.actor).toBe("web");
	cli(["edit", "-", "--base", String(moved.revision)], {
		type: "restore",
		revision,
	});
	await expect(canvas).toHaveAttribute("data-revision", String(revision + 2));
});

test("restoring cannot overwrite a revision saved while the dialog is open", async ({
	page,
}) => {
	const start = cli(["scene"]).revision;
	const { revision } = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(start),
	]);
	await page.goto(origin);
	const canvas = page.locator("canvas");
	await expect(canvas).toHaveAttribute("data-revision", String(revision), {
		timeout: 12000,
	});
	await page
		.locator(".entry")
		.filter({ has: page.getByText(`r${start}`, { exact: true }) })
		.click();
	const restore = page.getByRole("button", { name: "復元する" });
	await expect(restore).toBeEnabled();
	const latest = cli(["edit", "-", "--base", String(revision)], {
		type: "params",
		values: { angle: 25 },
	});
	await expect(canvas).toHaveAttribute(
		"data-revision",
		String(latest.revision),
	);
	await expect(page.locator(".waiting")).toHaveCount(0);
	await expect(restore).toBeDisabled({ timeout: 1500 });
	await page.getByRole("button", { name: "キャンセル" }).click();
	expect(cli(["scene"]).sourceHash).toBe(latest.sourceHash);
});

test("changing the selection during a drag cancels the gesture", async ({
	page,
}) => {
	const { revision } = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(cli(["scene"]).revision),
	]);
	cli(["select", "rest", "--base", String(revision)]);
	const edits: string[] = [];
	page.on("request", (r) => {
		if (r.url().endsWith("/api/edit")) edits.push(r.postData() ?? "");
	});
	await page.goto(origin);
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-revision",
		String(revision),
		{ timeout: 12000 },
	);
	await page.getByRole("button", { name: "移動", exact: true }).click();
	await page.mouse.move(796, 461);
	await page.mouse.down();
	await page.mouse.move(815, 465, { steps: 3 });
	cli(["select", "lip", "--base", String(revision)]);
	await expect(page.locator(".partTitle")).toContainText("lip");
	await page.mouse.move(849, 473, { steps: 5 });
	await page.mouse.up();
	await page.evaluate(
		() =>
			new Promise<void>((done) =>
				requestAnimationFrame(() => requestAnimationFrame(() => done())),
			),
	);
	expect(edits).toEqual([]);
	expect(cli(["scene"]).revision).toBe(revision);
});

test("retries interrupted reads, preserves pending parameters on selection, and recovers from a failed mesh", async ({
	page,
}) => {
	test.setTimeout(50000);
	const { revision } = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(cli(["scene"]).revision),
	]);
	cli(["select", "base", "--base", String(revision)]);
	let reads = 0;
	await page.route("**/api/scene", (route) => {
		reads++;
		return reads === 1 ? route.abort() : route.continue();
	});
	await page.route("**/glb", (route) => route.abort(), { times: 1 });
	await page.goto(origin);
	await expect(page.getByAltText("シーンの四面図")).toBeVisible({
		timeout: 12000,
	});
	await page.getByRole("button", { name: "3D を再試行" }).click();
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-revision",
		String(revision),
		{ timeout: 12000 },
	);
	expect(reads).toBe(2);
	const field = page.getByLabel("angle", { exact: true });
	await field.fill("23");
	cli(["select", "lip", "--base", String(revision)]);
	await expect(page.locator(".partTitle")).toContainText("lip");
	await expect(field).toHaveValue("23");
	expect(reads).toBe(2);
	await field.press("Escape");
	await expect(field).toHaveValue("15");
	expect(cli(["scene"]).revision).toBe(revision);
	await page.getByRole("button", { name: "スクリプト", exact: true }).click();
	const modal = page.getByRole("dialog");
	await modal.getByLabel("Forma-Pipe").fill("a=unknown(2)");
	await modal.getByRole("button", { name: "検査して反映" }).click();
	await expect(modal.getByRole("alert")).toBeVisible();
	await expect(modal.getByLabel("Forma-Pipe")).toHaveValue("a=unknown(2)");
	expect(cli(["scene"]).revision).toBe(revision);
});

test("picking uses the mesh name even if another group has the same name", async ({
	page,
}) => {
	const stand = await readFile("examples/stand.forma", "utf8");
	const { revision } = cli(
		["edit", "-", "--base", String(cli(["scene"]).revision)],
		{
			type: "replace",
			source: `${stand}\nbase = base | group("rest")\n`,
		},
	);
	cli(["select", "base", "--base", String(revision)]);
	await page.goto(origin);
	const canvas = page.locator("canvas");
	await expect(canvas).toHaveAttribute("data-revision", String(revision), {
		timeout: 12000,
	});
	await page.mouse.click(819, 404);
	await expect(page.locator(".partTitle")).toContainText("rest");
	expect(cli(["scene"]).selected).toBe("rest");
	await page.getByLabel("任意の色").fill("#ff0000");
	await expect(canvas).toHaveAttribute("data-revision", String(revision + 1), {
		timeout: 10000,
	});
	expect(cli(["scene"]).source).toContain("rest = rest | color(1, 0, 0)");
	cli(["apply", "examples/stand.forma", "--base", String(revision + 1)]);
});
