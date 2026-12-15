import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { assistantRequest, type Candidate } from "../shared/schemas/candidate";
import type { Part, Scene, Vec } from "../shared/schemas/scene";
import { type GlbProbe, glbProbe, throughHole } from "./geometry";

const port = process.env.WB_TEST_PORT;
if (!port || !/^\d+$/.test(port))
	throw new Error(
		"Set WB_TEST_PORT to a disposable studio. This test edits its scene.",
	);
const origin = `http://127.0.0.1:${port}`;
const collaboration = process.env.WB_TEST_COLLABORATION;
if (collaboration && collaboration !== "fixed" && collaboration !== "live")
	throw new Error("WB_TEST_COLLABORATION must be fixed or live");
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
		if (new URL(r.url()).pathname === "/api/edit")
			edits.push(r.postData() ?? "");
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
	await page.route(
		(url) => url.pathname === "/api/scene",
		(route) => {
			reads++;
			return reads === 1 ? route.abort() : route.continue();
		},
	);
	await page.route(
		(url) => url.pathname.endsWith("/glb"),
		(route) => route.abort(),
		{ times: 1 },
	);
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

test("browser and CLI share the pivot and enforce contact constraints", async ({
	page,
}) => {
	test.setTimeout(50000);
	const prior: Scene = cli(["scene"]);
	const cleared: Scene = cli(["edit", "-", "--base", String(prior.revision)], {
		type: "constraints",
		checks: [],
	});
	let stand: Scene = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(cleared.revision),
	]);
	const id = stand.partIds.rest;
	expect(id).toBeDefined();
	if (!id) throw new Error("No rest part ID");
	if (stand.pivots[id] && stand.pivots[id] !== "center")
		stand = cli(["edit", "-", "--base", String(stand.revision)], {
			type: "pivot",
			part: id,
			pivot: "center",
		});
	cli(["select", id, "--base", String(stand.revision)]);
	await page.goto(origin);
	const canvas = page.locator("canvas");
	const shown = async (rev: number) =>
		expect(canvas).toHaveAttribute("data-revision", String(rev), {
			timeout: 12000,
		});
	await shown(stand.revision);
	const contact = page.getByLabel("base と rest の接触を保持");
	await contact.click();
	await shown(stand.revision + 1);
	await expect(contact).toBeChecked();
	await page
		.getByRole("combobox", { name: "回転支点", exact: true })
		.selectOption("bottom");
	await shown(stand.revision + 2);
	const rotation = page.getByLabel("追加回転 X", { exact: true });
	await rotation.fill("5");
	await rotation.press("Enter");
	await shown(stand.revision + 3);
	const rotated: Scene = cli(["scene"]);
	expect(rotated.report.parts.rest?.bbox_min[2]).toBeCloseTo(6, 4);
	expect(rotated.report.parts.rest?.bottomCenter).toEqual([0, 10, 6]);
	expect(rotated.report.checks).toContainEqual({
		expected: { kind: "contact", a: "base", b: "rest" },
		actual: "FlushContact",
		passed: true,
	});
	const rejected = cli(
		["edit", "-", "--base", String(rotated.revision), "--only", id],
		{
			type: "translate",
			part: id,
			deltaMm: [0, 0, 30],
		},
		1,
	);
	expect(rejected.status).toBe(422);
	expect(cli(["scene"]).revision).toBe(rotated.revision);
	const changed: Scene = cli(
		["edit", "-", "--base", String(rotated.revision)],
		{ type: "params", values: { floor: 8 } },
	);
	await shown(changed.revision);
	await expect(page.locator(".pivotPosition")).toHaveText("0, 10, 8 mm");
	expect(changed.partIds.rest).toBe(id);
	await page.reload();
	await shown(changed.revision);
	await expect(
		page.getByRole("combobox", { name: "回転支点", exact: true }),
	).toHaveValue("bottom");
	const restored = cli(["edit", "-", "--base", String(changed.revision)], {
		type: "restore",
		revision: stand.revision,
	});
	await shown(restored.revision);
});

test("a CLI proposal appears in the browser and is saved only after adoption", async ({
	page,
}) => {
	test.setTimeout(50000);
	const start: Scene = cli(["scene"]);
	const undo = cli(["edit", "-", "--base", String(start.revision)], {
		type: "constraints",
		checks: [],
	});
	const seeded: Scene = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(undo.revision),
	]);
	const stale: Candidate = cli(
		["propose", "-", "--base", String(seeded.revision), "--only", "rest"],
		{ type: "params", values: { angle: 16 } },
	);
	await expect
		.poll(async () => {
			const response = await page.request.get(
				`${origin}/api/candidates/${stale.id}`,
			);
			return (await response.json()).status;
		})
		.toBe("ready");
	const base: Scene = cli(["edit", "-", "--base", String(seeded.revision)], {
		type: "params",
		values: { angle: 19 },
	});
	await page.goto(origin);
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-revision",
		String(base.revision),
		{ timeout: 12000 },
	);
	await page
		.getByRole("button", { name: "AI と変更候補", exact: true })
		.click();
	const panel = page.locator(".candidatePanel");
	const choices = panel.getByRole("combobox", { name: "候補", exact: true });
	await expect(choices).toHaveValue(stale.id);
	const candidate = cli(
		["propose", "-", "--base", String(base.revision), "--only", "rest"],
		{ type: "params", values: { angle: 18 } },
	);
	await expect(choices).toHaveValue(candidate.id);
	await expect(panel.getByText(/比較できます/)).toBeVisible({ timeout: 12000 });
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-candidate",
		candidate.id,
	);
	await choices.selectOption(stale.id);
	await expect(panel.getByText(/採用するには再評価してください/)).toBeVisible();
	await expect(page.locator("canvas")).not.toHaveAttribute(
		"data-candidate",
		/.+/,
	);
	await choices.selectOption("");
	await expect(choices).toHaveValue(candidate.id);
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-candidate",
		candidate.id,
	);
	expect(cli(["scene"]).revision).toBe(base.revision);
	const response = await page.request.get(
		`${origin}/api/candidates/${candidate.id}/files/glb`,
	);
	const preview = await response.body();
	await page.goto(
		`${origin}/?sceneId=${base.sceneId}&candidate=${candidate.id}`,
	);
	await expect(choices).toHaveValue(candidate.id);
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-candidate",
		candidate.id,
	);
	await panel.getByRole("button", { name: "採用", exact: true }).click();
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-revision",
		String(base.revision + 1),
		{ timeout: 12000 },
	);
	await expect(panel.getByText(/採用済み/)).toBeVisible();
	expect(cli(["scene"]).params.angle).toBe(18);
	const applied = await page.request.get(
		`${origin}/api/revisions/${base.revision + 1}/glb`,
	);
	expect(await applied.body()).toEqual(preview);
});

async function modelEditor(page: Page) {
	const current = () => cli(["scene"]) as Scene;
	let revision = current().revision;
	const canvas = page.locator("canvas");
	const button = (name: string) =>
		page.getByRole("button", { name, exact: true });
	const shown = async () => {
		await expect(canvas).toHaveAttribute("data-revision", String(revision), {
			timeout: 17000,
		});
		await expect(canvas).toHaveAttribute("aria-busy", "false");
	};
	const next = async (action: () => Promise<void>) => {
		await action();
		revision++;
		await shown();
	};
	await page.goto(origin);
	await shown();
	await next(async () => {
		await button("追加").click();
		page.once("dialog", (d) => void d.accept());
		await button("空のシーンを作成").click();
	});
	expect(Object.keys(current().report.parts)).toEqual([]);

	return {
		current,
		next,
		async add(shape: string, name: string, size: Vec, at: Vec) {
			await next(async () => {
				await button("追加").click();
				await button("寸法を指定して追加").click();
				const form = page.getByRole("dialog", { name: "寸法を指定して追加" });
				await form
					.getByRole("combobox", { name: "形状", exact: true })
					.selectOption(shape);
				await form.getByLabel("部品名", { exact: true }).fill(name);
				for (const [label, value] of [
					["幅 X", size[0]],
					["奥行 Y", size[1]],
					["高さ Z", size[2]],
					["中心 X", at[0]],
					["中心 Y", at[1]],
					["底面 Z", at[2] - size[2] / 2],
				] as const)
					await form.getByLabel(label, { exact: true }).fill(String(value));
				await form
					.getByRole("button", { name: "追加する", exact: true })
					.click();
			});
		},
		async select(name: string) {
			const row = page
				.locator(".treeItem")
				.filter({ has: page.getByText(name, { exact: true }) });
			await row.click();
			await expect(row).toHaveAttribute("aria-pressed", "true");
		},
		async operation(type: string, values: Record<string, string | number>) {
			await next(async () => {
				await page.getByText("加工", { exact: true }).click();
				const form = page.locator("form.modelForm");
				await form
					.getByRole("combobox", { name: "加工方法", exact: true })
					.selectOption(type);
				for (const [label, value] of Object.entries(values)) {
					const input = form.getByLabel(label, { exact: true });
					if (typeof value === "number") await input.fill(String(value));
					else
						await form
							.getByRole("combobox", { name: label, exact: true })
							.selectOption(value);
				}
				await form.getByRole("button", { name: "適用", exact: true }).click();
			});
		},
		async rotate(degrees: number) {
			await next(async () => {
				const field = page.getByLabel("追加回転 X", { exact: true });
				await field.fill(String(degrees));
				await field.press("Enter");
			});
		},
		async pivot(point: string) {
			await next(() =>
				page
					.getByRole("combobox", { name: "回転支点", exact: true })
					.selectOption(point)
					.then(() => {}),
			);
		},
	};
}

const candidateButton = (page: Page) =>
	page.getByRole("button", { name: "AI と変更候補", exact: true });

async function revisionGlb(page: Page, revision: number) {
	const response = await page.request.get(
		`${origin}/api/revisions/${revision}/glb`,
	);
	expect(response.ok()).toBe(true);
	return response.body();
}

async function downloadGlb(page: Page, revision: number) {
	const downloaded = page.waitForEvent("download");
	await page.getByRole("link", { name: "GLB", exact: true }).click();
	const file = await downloaded;
	expect(file.suggestedFilename()).toBe(`scene-r${revision}.glb`);
	const glb = await readFile(await file.path());
	expect(glb).toEqual(await revisionGlb(page, revision));
	return glb;
}

async function compareAssistantEdit(
	page: Page,
	base: Scene,
	part: string,
	prompt: string,
) {
	const configured = await page.request.get(`${origin}/api/assistant`);
	const { model }: { model: string | null } = await configured.json();
	if (collaboration === "fixed") expect(model).toBe("browser-fixture");
	else {
		expect(
			model,
			"Configure the live model in the disposable server",
		).toBeTruthy();
		expect(model).not.toBe("browser-fixture");
	}
	const selectedId = base.partIds[part];
	if (!selectedId) throw new Error(`Missing modeled part ${part}`);
	await candidateButton(page).click();
	const panel = page.locator(".candidatePanel");
	await panel.getByLabel("LLM に変更を依頼").fill(prompt);
	const posted = page.waitForResponse(
		(response) =>
			response.url() === `${origin}/api/assistant?sceneId=${base.sceneId}` &&
			response.request().method() === "POST",
	);
	await panel.getByRole("button", { name: "候補を作る", exact: true }).click();
	const response = await posted;
	expect(response.status()).toBe(202);
	const request = assistantRequest.parse(response.request().postDataJSON());
	expect(request).toMatchObject({
		baseRevision: base.revision,
		selectedOnly: true,
		selectedId,
		prompt,
		view: { position: expect.any(Array), target: expect.any(Array) },
		image: expect.stringMatching(/^data:image\/jpeg;base64,/),
	});
	const url = `${origin}/api/candidates/${request.id}`;
	const read = async (): Promise<Candidate> =>
		(await page.request.get(url)).json();
	await expect
		.poll(async () => (await read()).status, {
			timeout: collaboration === "live" ? 340000 : 15000,
			intervals: [100, 250, 500, 1000],
		})
		.not.toBe("running");
	const candidate = await read();
	expect(
		candidate,
		candidate.error ?? "Candidate should pass its checks",
	).toMatchObject({
		id: request.id,
		baseRevision: base.revision,
		selectedId,
		status: "ready",
		actor: "assistant",
		outsideScope: [],
	});
	expect(candidate.differences.map((diff) => diff.id)).toEqual([selectedId]);
	await expect(panel.getByRole("status")).toContainText("比較できます");
	await expect(page.locator("canvas")).toHaveAttribute(
		"data-candidate",
		request.id,
	);
	const preview = await page.request.get(`${url}/files/glb`);
	expect(preview.ok()).toBe(true);
	return { candidate, glb: await preview.body() };
}

async function adoptAssistantEdit(
	page: Page,
	model: Awaited<ReturnType<typeof modelEditor>>,
	base: Scene,
	preview: Awaited<ReturnType<typeof compareAssistantEdit>>,
) {
	expect(model.current()).toMatchObject({
		revision: base.revision,
		sourceHash: base.sourceHash,
	});
	const panel = page.locator(".candidatePanel");
	await model.next(() =>
		panel.getByRole("button", { name: "採用", exact: true }).click(),
	);
	const adopted = model.current();
	expect(adopted).toMatchObject({
		revision: base.revision + 1,
		actor: "assistant",
	});
	await expect(panel.getByRole("status")).toContainText("採用済み");
	const glb = await downloadGlb(page, adopted.revision);
	expect(glb).toEqual(preview.glb);
	await candidateButton(page).click();
	console.log(
		JSON.stringify({
			mode: collaboration,
			candidateId: preview.candidate.id,
			part: preview.candidate.differences[0]?.name,
			baseRevision: base.revision,
			adoptedRevision: adopted.revision,
			glbHash: createHash("sha256").update(glb).digest("hex"),
		}),
	);
	return adopted;
}

function checkFourHoles(probe: GlbProbe, radius: number) {
	for (const x of [-32, 32]) {
		for (const y of [-16, 16]) {
			expect(throughHole(probe, x, y, radius), `Bore at ${x}, ${y}`).toBe(true);
		}
	}
}

function checkTrayWalls(probe: GlbProbe, wall: number) {
	// The open top exposes the floor. The four side measurements start inside.
	expect(probe([0, 0, 25], [0, 0, -1])).toBeCloseTo(25 - wall, 2);
	for (const sign of [-1, 1]) {
		expect(probe([0, 0, 12], [sign, 0, 0])).toBeCloseTo(55 - wall, 2);
		expect(probe([0, 0, 12], [0, sign, 0])).toBeCloseTo(37.5 - wall, 2);
	}
}

function checkRoundedCorners(before: GlbProbe, after: GlbProbe, size: Vec) {
	const [width, depth, height] = size;
	for (const x of [-1, 1]) {
		for (const y of [-1, 1]) {
			const outside: Vec = [
				x * (width / 2 + 1),
				y * (depth / 2 - 0.5),
				height / 2,
			];
			const direction: Vec = [-x, 0, 0];
			const edge = before(outside, direction);
			if (edge === undefined) throw new Error("Missing rounded edge");
			expect(edge).toBeGreaterThan(1);
			expect(after(outside, direction)).toBeCloseTo(edge, 3);
		}
	}
}

function checkBounds(before: Part | undefined, after: Part | undefined) {
	if (!before || !after) throw new Error("Missing part for bounds comparison");
	for (const axis of [0, 1, 2] as const) {
		expect(after.bbox_min[axis]).toBeCloseTo(before.bbox_min[axis], 6);
		expect(after.size[axis]).toBeCloseTo(before.size[axis], 6);
	}
}

test("create a four-hole plate and an open tray using only the modeling controls", {
	tag: "@collaboration",
}, async ({ page }) => {
	test.setTimeout(collaboration === "live" ? 750000 : 170000);
	const plate = await modelEditor(page);
	await plate.add("box", "plate", [80, 48, 6], [0, 0, 3]);
	await plate.operation("bevel", { "幅 mm": 4, 分割数: 4 });
	await plate.add("cyl", "drill", [4, 4, 8], [-32, -16, 3]);
	await plate.operation("array", { "間隔 X": 64 });
	await plate.operation("array", { "間隔 X": 0, "間隔 Y": 32 });
	await plate.select("plate");
	await plate.operation("boolean", { 加工に使う部品: "drill" });
	await plate.operation("section", { "高さ mm": 0.05 });
	await plate.operation("section", { "高さ mm": 3 });
	await plate.operation("section", { "高さ mm": 5.95 });
	const builtPlate = plate.current();
	const plateReport = builtPlate.report;
	const plateSections = [0.05, 3, 5.95].map((zMm) => ["plate", zMm, 5]);
	expect(Object.keys(plateReport.parts)).toEqual(["plate"]);
	for (const [axis, value] of [80, 48, 6].entries())
		expect(plateReport.parts.plate?.size[axis]).toBeCloseTo(value, 8);
	expect(
		plateReport.sections?.map(({ part, zMm, loops }) => [part, zMm, loops]),
	).toEqual(plateSections);
	const originalPlate = await glbProbe(
		await revisionGlb(page, builtPlate.revision),
	);
	checkFourHoles(originalPlate, 2);
	if (collaboration) {
		const preview = await compareAssistantEdit(
			page,
			builtPlate,
			"plate",
			"選択した板にある4つの貫通穴を、同じ中心のまま直径6 mmに広げてください。板の外形寸法、位置、面取り、断面計測は維持してください。",
		);
		checkBounds(plateReport.parts.plate, preview.candidate.report?.parts.plate);
		expect(
			preview.candidate.report?.sections?.map(({ part, zMm, loops }) => [
				part,
				zMm,
				loops,
			]),
		).toEqual(expect.arrayContaining(plateSections));
		const changedPlate = await glbProbe(preview.glb);
		checkFourHoles(changedPlate, 3);
		checkRoundedCorners(originalPlate, changedPlate, [80, 48, 6]);
		await adoptAssistantEdit(page, plate, builtPlate, preview);
	}

	const tray = await modelEditor(page);
	await tray.add("box", "tray", [110, 75, 24], [0, 0, 12]);
	await tray.operation("bevel", { "幅 mm": 10, 分割数: 8 });
	await tray.operation("shell", { "壁厚 mm": 3 });
	await tray.operation("section", { "高さ mm": 12 });
	const scene = tray.current();
	for (const [axis, value] of [110, 75, 24].entries())
		expect(scene.report.parts.tray?.size[axis]).toBeCloseTo(value, 8);
	expect(scene.report.sections?.[0]).toMatchObject({
		part: "tray",
		zMm: 12,
		loops: 2,
	});
	expect(scene.source).toContain("shell(3, open_top=true)");
	const originalTray = await glbProbe(await revisionGlb(page, scene.revision));
	checkTrayWalls(originalTray, 3);
	await page.getByText("表示とスナップ", { exact: true }).click();
	await page.getByLabel("平行投影", { exact: true }).check();
	await page.getByLabel("水平断面", { exact: true }).check();
	await page.getByLabel("高さ Z mm", { exact: true }).fill("12");
	await expect(page.getByLabel("高さ Z mm", { exact: true })).toHaveValue("12");
	if (collaboration) {
		const preview = await compareAssistantEdit(
			page,
			scene,
			"tray",
			"このトレーの壁と底の厚さを 3 mm から 4 mm にしてください。上面を開いたまま、外形寸法、位置、角丸、Z=12 mm の断面計測を維持してください。",
		);
		checkBounds(scene.report.parts.tray, preview.candidate.report?.parts.tray);
		expect(preview.candidate.report?.sections).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ part: "tray", zMm: 12, loops: 2 }),
			]),
		);
		const changedTray = await glbProbe(preview.glb);
		checkTrayWalls(changedTray, 4);
		checkRoundedCorners(originalTray, changedTray, [110, 75, 24]);
		await adoptAssistantEdit(page, tray, scene, preview);
	}
});

test("create the dimensional stand in the browser and verify its geometry with the CLI", {
	tag: "@collaboration",
}, async ({ page }) => {
	test.setTimeout(collaboration === "live" ? 750000 : 180000);
	const model = await modelEditor(page);
	await model.add("box", "base", [90, 70, 6], [0, 0, 4]);
	await model.operation("bevel", { "幅 mm": 8, 分割数: 8 });
	await model.operation("align", { 軸: "z", "座標 mm": 0 });
	await page.getByText("加工履歴", { exact: true }).click();
	await model.next(() =>
		page.getByRole("button", { name: "整列 を前へ", exact: true }).click(),
	);
	expect(model.current().steps.map((step) => step.type)).toEqual([
		"add",
		"align",
		"bevel",
	]);
	await model.add("box", "rest", [70, 80, 6], [0, 0, 0]);
	await model.operation("bevel", { "幅 mm": 9, 分割数: 8 });
	await model.add("cyl", "bore", [26, 26, 8], [0, 5, 0]);
	await model.select("rest");
	await model.operation("boolean", { 加工に使う部品: "bore" });
	await model.pivot("origin");
	await model.rotate(90);
	await model.operation("translate", { "移動 Y": -3, "移動 Z": 40 });
	await model.rotate(-15);
	await model.operation("translate", { "移動 Y": 10, "移動 Z": 6 });
	await model.add("box", "lip", [70, 5, 10], [0, -24, 11]);
	await model.operation("bevel", { "幅 mm": 2, 分割数: 4 });
	await model.add("box", "notch", [14, 9, 9], [0, -24, 13]);
	await model.select("lip");
	await model.operation("boolean", { 加工に使う部品: "notch" });
	await model.select("rest");
	await model.pivot("bottom");
	expect(model.current().report.contacts).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ a: "base", b: "rest", kind: "FlushContact" }),
		]),
	);
	const holdContact = page.getByRole("checkbox", {
		name: "base と rest の接触を保持",
	});
	await model.next(() => holdContact.click());
	await expect(holdContact).toBeChecked();
	const built = model.current();
	expect(Object.keys(built.report.parts)).toEqual(["base", "lip", "rest"]);
	const check = spawnSync(
		"bun",
		["cli/wb.ts", "check", "-", "--expect", "examples/stand.json"],
		{
			input: built.source,
			encoding: "utf8",
		},
	);
	expect(check.status, check.stdout + check.stderr).toBe(0);
	expect(
		JSON.parse(check.stdout).report.checks.map(
			(row: { passed: boolean }) => row.passed,
		),
	).toEqual([true, true, true, true]);

	const temp = await mkdtemp(join(tmpdir(), "wb-stand-flow-"));
	try {
		const expectations = JSON.parse(
			await readFile("examples/stand.json", "utf8"),
		);
		expectations[3].degrees = 10;
		const conditions = join(temp, "stand-10.json");
		await writeFile(conditions, JSON.stringify(expectations));
		const panel = page.locator(".candidatePanel");
		if (collaboration) {
			const preview = await compareAssistantEdit(
				page,
				built,
				"rest",
				"選択した背板を今より5度起こしてください。下端の位置と台座との接触を保って、他の部品はそのままにしてください。変更後の背板の傾きを検査してください。",
			);
			expect(preview.candidate.report?.parts.rest?.bottomCenter).toEqual(
				built.report.parts.rest?.bottomCenter,
			);
			await expect(panel.getByText(/rest の下端の基準点/)).toContainText(
				"0, 10, 6 → 0, 10, 6 mm",
			);
			await expect(panel.getByText(/実測 接触/).first()).toBeVisible();
			const slope = panel.locator("p.good").filter({ hasText: "rest の傾き" });
			await expect(slope).toBeVisible();
			const measured = Number(
				(await slope.textContent())?.match(/実測 ([\d.]+)°/)?.[1],
			);
			expect(Math.abs(measured - 10)).toBeLessThanOrEqual(0.1);
			await adoptAssistantEdit(page, model, built, preview);
		} else {
			const candidate = cli(
				[
					"propose",
					"-",
					"--base",
					String(built.revision),
					"--only",
					"rest",
					"--expect",
					conditions,
				],
				{ type: "rotate", part: "rest", degrees: [5, 0, 0], pivot: "bottom" },
			);
			await candidateButton(page).click();
			await panel
				.getByRole("combobox", { name: "候補", exact: true })
				.selectOption(candidate.id);
			await expect(panel.getByText(/比較できます/)).toBeVisible({
				timeout: 12000,
			});
			await expect(page.locator("canvas")).toHaveAttribute(
				"data-candidate",
				candidate.id,
			);
			expect(model.current().revision).toBe(built.revision);
			await model.next(() =>
				panel.getByRole("button", { name: "採用", exact: true }).click(),
			);
			await candidateButton(page).click();
		}
		await model.select("lip");
		await model.next(async () => {
			const x = page.getByLabel("中心位置 X", { exact: true });
			await x.fill("2");
			await x.press("Enter");
		});
		const edited = model.current();
		expect(edited.revision).toBe(built.revision + 2);
		expect(edited.report.parts.lip?.bbox_min[0]).toBeCloseTo(-33, 4);
		expect(edited.report.parts.rest?.bottomCenter).toEqual([0, 10, 6]);
		const editedGlb = await downloadGlb(page, edited.revision);
		const confirmed = spawnSync(
			"bun",
			["cli/wb.ts", "check", "-", "--expect", conditions],
			{
				input: edited.source,
				encoding: "utf8",
			},
		);
		expect(confirmed.status, confirmed.stdout + confirmed.stderr).toBe(0);
		if (collaboration) {
			const followup = await compareAssistantEdit(
				page,
				edited,
				"lip",
				"選択している受けを今の位置から X の正方向へさらに 1 mm 動かしてください。台座との接触と他の部品は維持してください。",
			);
			expect(followup.candidate.report?.parts.lip?.bbox_min[0]).toBeCloseTo(
				-32,
				4,
			);
			expect(followup.candidate.differences[0]?.fields).toEqual(["position"]);
			await adoptAssistantEdit(page, model, edited, followup);
		}
		const exported = join(temp, "stand");
		cli(["export", exported, "--revision", String(edited.revision)]);
		expect(await readFile(join(exported, "scene.glb"))).toEqual(editedGlb);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

test("select a part, compare and discard a browser request, then adopt and restore", async ({
	page,
}) => {
	test.setTimeout(70000);
	const scene = (): Scene => cli(["scene"]);
	const empty = cli(["edit", "-", "--base", String(scene().revision)], {
		type: "new",
	});
	const base: Scene = cli([
		"apply",
		"examples/stand.forma",
		"--base",
		String(empty.revision),
	]);
	const subjects = [
		{ prompt: "この背板を今より5度起こして。下端はそのまま。", angle: 10 },
		{ prompt: "この背板を今より3度起こして。下端はそのまま。", angle: 12 },
	];
	const received: string[] = [];
	const original = await page.request.get(
		`${origin}/api/revisions/${base.revision}/glb`,
	);
	expect(original.ok()).toBe(true);
	await page.route(
		(url) => url.pathname === "/api/assistant",
		async (route) => {
			if (route.request().method() === "GET") {
				await route.fulfill({ json: { model: "fixture" } });
				return;
			}
			const request = assistantRequest.parse(route.request().postDataJSON());
			const subject = subjects[received.length];
			if (!subject) throw new Error("Unexpected request");
			expect(request).toMatchObject({
				prompt: subject.prompt,
				baseRevision: base.revision,
				selectedId: base.partIds.rest,
				selectedOnly: true,
				view: { position: expect.any(Array), target: expect.any(Array) },
				image: expect.stringMatching(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+/),
			});
			received.push(request.id);
			// Only the proposal source is fixed. The studio evaluates, compares and saves it.
			const response = await page.request.post(`${origin}/api/candidates`, {
				data: {
					id: request.id,
					actor: "web",
					baseRevision: request.baseRevision,
					scope: [request.selectedId],
					change: { type: "params", values: { angle: subject.angle } },
					expectations: [
						{ kind: "contact", a: "base", b: "rest" },
						{
							kind: "slope",
							part: "rest",
							axis: "y",
							zMm: [20, 70],
							degrees: subject.angle,
							toleranceDeg: 0.1,
						},
					],
				},
			});
			expect(response.status()).toBe(202);
			await route.fulfill({ response });
		},
	);
	await page.goto(origin);
	const canvas = page.locator("canvas");
	const shown = async (revision: number) => {
		await expect(canvas).toHaveAttribute("data-revision", String(revision), {
			timeout: 12000,
		});
		await expect(canvas).toHaveAttribute("aria-busy", "false");
	};
	await shown(base.revision);
	const rest = page
		.locator(".treeItem")
		.filter({ has: page.getByText("rest", { exact: true }) });
	await rest.click();
	await expect(rest).toHaveAttribute("aria-pressed", "true");
	await page
		.getByRole("button", { name: "AI と変更候補", exact: true })
		.click();
	const panel = page.locator(".candidatePanel");
	for (const [index, subject] of subjects.entries()) {
		await panel.getByLabel("LLM に変更を依頼").fill(subject.prompt);
		await panel
			.getByRole("button", { name: "候補を作る", exact: true })
			.click();
		await expect(panel.getByRole("status")).toContainText("比較できます", {
			timeout: 12000,
		});
		const slope = panel.locator("p.good").filter({ hasText: "rest の傾き" });
		await expect(slope).toContainText(`目標 ${subject.angle}°`);
		const actual = Number(
			(await slope.textContent())?.match(/実測 ([\d.]+)°/)?.[1],
		);
		expect(Math.abs(actual - subject.angle)).toBeLessThanOrEqual(0.1);
		await expect(
			panel.locator("p.good").filter({ hasText: "base ↔ rest" }),
		).toContainText("実測 接触");
		const candidateId = received[index];
		if (!candidateId) throw new Error("Browser request was not captured");
		await expect(canvas).toHaveAttribute("data-candidate", candidateId);
		const overlay = panel.getByRole("checkbox", {
			name: "候補を緑の輪郭で重ねる",
		});
		await overlay.uncheck();
		await expect(canvas).not.toHaveAttribute("data-candidate", /.+/);
		await overlay.check();
		await expect(canvas).toHaveAttribute("data-candidate", candidateId);
		expect(scene()).toMatchObject({
			revision: base.revision,
			sourceHash: base.sourceHash,
		});
		if (index === 0) {
			await panel.getByRole("button", { name: "破棄", exact: true }).click();
			await expect(panel.getByRole("status")).toContainText("破棄済み");
			await expect(canvas).not.toHaveAttribute("data-candidate", /.+/);
			expect(scene().revision).toBe(base.revision);
		}
	}
	expect(new Set(received).size).toBe(2);
	await panel.getByRole("button", { name: "採用", exact: true }).click();
	await shown(base.revision + 1);
	await expect(panel.getByRole("status")).toContainText("採用済み");
	expect(scene().params.angle).toBe(12);
	await page
		.locator(".entry")
		.filter({ has: page.getByText(`r${base.revision}`, { exact: true }) })
		.click();
	await page.getByRole("button", { name: "復元する", exact: true }).click();
	await shown(base.revision + 2);
	expect(scene()).toMatchObject({
		sourceHash: base.sourceHash,
		params: { angle: 15 },
	});
	const restored = await page.request.get(
		`${origin}/api/revisions/${scene().revision}/glb`,
	);
	expect(restored.ok()).toBe(true);
	expect(await restored.body()).toEqual(await original.body());
});

test("create and adjust an unselected draft twice, compare, adopt once and reopen the exact version", async ({
	page,
}) => {
	test.skip(
		collaboration !== "fixed",
		"Uses the local multi-turn model fixture",
	);
	test.setTimeout(60000);
	const read = (): Scene => cli(["scene"]);
	const base = read();
	await page.goto(origin);
	await candidateButton(page).click();
	const panel = page.locator(".candidatePanel");
	await panel.getByRole("combobox", { name: "依頼先" }).selectOption("new");
	let parent: Candidate | undefined;
	for (const [index, prompt] of [
		"卓上スタンドを作って",
		"背板を少し起こして",
		"今の半分だけ戻して",
	].entries()) {
		await panel.getByLabel("LLM に変更を依頼").fill(prompt);
		const posted = page.waitForResponse(
			(r) =>
				r.url().includes("/api/assistant?") && r.request().method() === "POST",
		);
		await panel.getByRole("button", { name: "候補を作る" }).click();
		const response = await posted;
		expect(response.status()).toBe(202);
		const request = assistantRequest.parse(response.request().postDataJSON());
		expect(request.selectedId).toBeNull();
		expect(request.parent).toEqual(
			parent ? { id: parent.id, hash: parent.hash } : undefined,
		);
		expect(request.image).toBeUndefined();
		await expect(panel.locator(".candidatePrompt")).toHaveText(prompt);
		await expect(panel.getByRole("status")).toContainText("比較できます");
		const candidate: Candidate = await (
			await page.request.get(`${origin}/api/candidates/${request.id}`)
		).json();
		expect(candidate.context?.params.angle).toBe([15, 11, 13][index]);
		if (index) {
			await expect(
				panel.getByAltText("同じ倍率で斜めと横から比較"),
			).toBeVisible({ timeout: 12000 });
			expect(candidate.differences.map((d) => d.name)).toEqual(["rest"]);
		}
		expect(read()).toMatchObject({
			revision: base.revision,
			selected: base.selected,
			projectId: base.projectId,
		});
		parent = candidate;
	}
	if (!parent) throw Error("Missing proposed draft");
	await page.goto(`${origin}/?sceneId=${base.sceneId}&candidate=${parent.id}`);
	await panel.getByRole("button", { name: "採用", exact: true }).click();
	await expect(panel.getByRole("status")).toContainText("採用済み");
	const saved = read();
	expect(saved).toMatchObject({
		revision: base.revision + 1,
		projectTitle: "会話で作ったスタンド",
		params: { angle: 13 },
	});
	expect(
		createHash("sha256")
			.update(await revisionGlb(page, saved.revision))
			.digest("hex"),
	).toBe(parent?.glbHash);
	const resume = await panel
		.getByRole("link", { name: "保存版を開く" })
		.getAttribute("href");
	expect(resume).toContain(`project=${saved.projectId}`);
	await panel.getByRole("link", { name: "保存版を開く" }).click();
	await expect(
		page.getByRole("dialog", { name: "作品ライブラリ" }),
	).toBeVisible();
	await expect(page.getByLabel("保存版", { exact: true })).toHaveValue(
		String(saved.revision),
	);
	await page.goto(
		origin +
			"/?sceneId=" +
			base.sceneId +
			"&project=" +
			base.projectId +
			"&revision=" +
			base.revision,
	);
	await expect(page.getByLabel("保存版", { exact: true })).toHaveValue(
		String(base.revision),
	);
	expect(read().revision).toBe(saved.revision);
	await page.getByRole("button", { name: "最新版で編集を再開" }).click();
	await expect.poll(() => read().projectId).toBe(base.projectId);
});

test("a concurrent proposal cannot redirect an adjustment to a different draft", async ({
	page,
}) => {
	test.skip(
		collaboration !== "fixed",
		"Uses the local multi-turn model fixture",
	);
	const current: Scene = cli(["scene"]);
	const source = await readFile("examples/stand.forma", "utf8");
	const base: Scene = cli(["edit", "-", "--base", String(current.revision)], {
		type: "createProject",
		title: "比較元",
		source,
	});
	const propose = async (prefix: string) => {
		// The list uses descending ID as a tiebreaker for simultaneous requests.
		const id = prefix + crypto.randomUUID().slice(prefix.length);
		const response = await page.request.post(
			`${origin}/api/candidates?sceneId=${base.sceneId}`,
			{
				data: {
					id,
					baseRevision: base.revision,
					actor: "cli",
					selectedId: null,
					change: { type: "createProject", title: prefix, source },
				},
			},
		);
		expect(response.status()).toBe(202);
		return id;
	};
	const first = await propose("111111");
	await page.goto(origin);
	await candidateButton(page).click();
	const panel = page.locator(".candidatePanel");
	const choices = panel.getByRole("combobox", { name: "候補", exact: true });
	await expect(choices).toHaveValue(first);
	await panel.getByRole("button", { name: "この案を調整" }).click();
	const second = await propose("222222");
	await expect(choices.locator(`option[value="${second}"]`)).toHaveCount(1);
	await expect(choices).toHaveValue(first);
	await choices.selectOption("");
	await expect(choices).toHaveValue(second);
	await expect(panel.getByRole("status")).toContainText("比較できます");
	await panel.getByRole("combobox", { name: "依頼先" }).selectOption("draft");
	await panel.getByLabel("LLM に変更を依頼").fill("背板を少し起こして");
	const third = await propose("333333");
	await expect(choices.locator(`option[value="${third}"]`)).toHaveCount(1);
	await expect(choices).toHaveValue(second);
	const posted = page.waitForResponse(
		(r) =>
			r.url().includes("/api/assistant?") && r.request().method() === "POST",
	);
	await panel.getByRole("button", { name: "候補を作る" }).click();
	const response = await posted;
	expect(response.status()).toBe(202);
	expect(
		assistantRequest.parse(response.request().postDataJSON()).parent?.id,
	).toBe(second);
	await expect(panel.getByRole("status")).toContainText("比較できます");
	expect(cli(["scene"]).revision).toBe(base.revision);
});

test("a question about unselected parts shows the numbered front view and retains the original request", async ({
	page,
}) => {
	test.skip(
		collaboration !== "fixed",
		"Uses the local multi-turn model fixture",
	);
	const base: Scene = cli(["scene"]);
	await page.goto(origin);
	await candidateButton(page).click();
	const panel = page.locator(".candidatePanel");
	const input = panel.getByLabel("LLM に変更を依頼");
	await input.fill("片方だけ少し変えて");
	await panel.getByRole("button", { name: "候補を作る" }).click();
	await expect(panel.getByRole("status")).toContainText("確認が必要");
	await expect(panel.getByAltText(/部品番号を付けた正面図/)).toBeVisible();
	await expect(
		panel.getByRole("button", { name: "採用", exact: true }),
	).toHaveCount(0);
	await panel.getByRole("button", { name: "回答を添えて続ける" }).click();
	await expect(input).toHaveValue(/片方だけ少し変えて.*回答/s);
	expect(cli(["scene"]).revision).toBe(base.revision);
});

test("activity is visible with the inspector closed, survives reload and opens the matching candidate", async ({
	page,
}) => {
	const current: Scene = cli(["scene"]);
	const base: Scene = cli(["edit", "-", "--base", String(current.revision)], {
		type: "createProject",
		title: "進捗の検証",
		source: await readFile("examples/stand.forma", "utf8"),
	});
	await page.goto(origin);
	const bar = page.getByRole("button", { name: "作業履歴" });
	const timeline = page.locator("#work-trace-list");
	await expect(bar).toContainText(`r${base.revision} を保存`);
	cli(["progress", "台座の寸法を検討中", "--base", String(base.revision)]);
	await expect(bar).toContainText("台座の寸法を検討中");
	const send = (path: string, data: object) =>
		page.request.post(`${origin}/api/${path}?sceneId=${base.sceneId}`, {
			data: { baseRevision: base.revision, ...data },
		});
	const requestId = crypto.randomUUID();
	expect(
		(
			await send("requests", {
				id: requestId,
				mode: "edit",
				prompt: "背板を少し起こす",
			})
		).ok(),
	).toBe(true);
	await expect(bar).toContainText("外部 AI の提案待ち");
	expect(
		(await send("activity", { requestId, message: "背板の角度を調整中" })).ok(),
	).toBe(true);
	await expect(bar).toContainText("背板の角度を調整中");
	await page.reload();
	await expect(bar).toContainText("背板の角度を調整中");
	const id = crypto.randomUUID();
	expect(
		(
			await send("candidates", {
				id,
				requestId,
				actor: "cli",
				selectedId: null,
				change: { type: "params", values: { angle: 11 } },
			})
		).status(),
	).toBe(202);
	await expect(bar).toContainText("採用待ち");
	await expect(page.locator(".candidatePanel")).toHaveCount(0);
	await bar.click();
	await expect(timeline).toContainText("実測完了");
	await expect(timeline).toContainText("背板の角度を調整中");
	await timeline.getByRole("button", { name: "候補を開く" }).first().click();
	await expect(
		page
			.locator(".candidatePanel")
			.getByRole("combobox", { name: "候補", exact: true }),
	).toHaveValue(id);
	expect(cli(["scene"]).revision).toBe(base.revision);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.reload();
	await bar.click();
	await expect(timeline).toBeVisible();
	expect(
		await page
			.locator(".workTrace")
			.evaluate((el) => el.scrollWidth <= el.clientWidth),
	).toBe(true);
});

test("live review shows an unsaved four-view preview and follows cancellation", async ({
	page,
}) => {
	test.skip(collaboration !== "fixed", "Uses the local delayed reviewer");
	const base: Scene = cli(["scene"]);
	await page.goto(origin);
	const bar = page.getByRole("button", { name: "作業履歴" });
	await bar.click();
	const id = crypto.randomUUID();
	const response = await page.request.post(
		`${origin}/api/assistant?sceneId=${base.sceneId}`,
		{
			data: {
				id,
				baseRevision: base.revision,
				selectedOnly: false,
				selectedId: null,
				newProject: true,
				prompt: "スタンドを作成",
			},
		},
	);
	expect(response.status()).toBe(202);
	await expect(bar).toContainText("四面図で外観を確認中");
	const preview = page.locator(".traceGroup").first().getByRole("img");
	await expect
		.poll(() => preview.evaluate((el) => (el as HTMLImageElement).naturalWidth))
		.toBeGreaterThan(0);
	expect(
		(
			await page.request.post(
				`${origin}/api/candidates/${id}/cancel?sceneId=${base.sceneId}`,
				{ data: {} },
			)
		).ok(),
	).toBe(true);
	await expect(bar).toContainText("停止しました");
	await expect(
		page.locator(".traceGroup").first().getByRole("img"),
	).toHaveCount(0);
	expect(cli(["scene"]).revision).toBe(base.revision);
});
