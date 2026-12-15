import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { eq } from "drizzle-orm";
import { createApp } from "../api/app/hono";
import { createDbRuntime, schema } from "../api/db";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";
import { read3mf, sha } from "../api/modules/print/formats";
import type { Assistant } from "../api/modules/scene/assistant";
import { candidateStore } from "../api/modules/scene/candidates";
import { emptyDesign } from "../api/modules/scene/design";
import { evaluate } from "../api/modules/scene/engine";
import { studio } from "../api/modules/scene/service";
import { createMcp } from "../mcp/server";
import { localAddress } from "../shared/origin";
import {
	type Candidate,
	candidateHash,
	proposal as proposalSchema,
} from "../shared/schemas/candidate";
import type { PrintRun, PrintSelection } from "../shared/schemas/print";
import { type Change, type Checks, partId } from "../shared/schemas/scene";

setDefaultTimeout(30000);
const close: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const f of close.splice(0).reverse()) await f();
});
const uuid = () => crypto.randomUUID();
const stand = await Bun.file("examples/stand.forma").text();
async function setup(assistant?: Assistant) {
	const dir = await mkdtemp(join(tmpdir(), "wb-modeling-"));
	close.push(() => rm(dir, { recursive: true, force: true }));
	const env = { databaseUrl: join(dir, "db.sqlite") };
	await runSqliteMigrations(env);
	const db = createDbRuntime(env);
	close.push(() => db.close());
	const scene = await studio(
		db.client,
		await Bun.file("examples/tray.forma").text(),
		assistant,
	);
	close.push(() => scene.candidates.close());
	close.push(() => scene.printing.close());
	const { origin } = localAddress();
	const app = createApp(scene, origin);
	const post = (path: string, body: unknown) =>
		app.request(`${origin}/api/${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	async function connect(approve?: boolean) {
		const service = createMcp(async (url, init) =>
			app.request(new Request(url, init)),
		);
		const client = new Client(
			{ name: "modeler", version: "1" },
			approve === undefined
				? {}
				: { capabilities: { elicitation: { form: {} } } },
		);
		if (approve !== undefined)
			client.setRequestHandler(ElicitRequestSchema, async () => ({
				action: "accept",
				content: { approve },
			}));
		const [a, b] = InMemoryTransport.createLinkedPair();
		await service.connect(a);
		await client.connect(b);
		close.push(async () => {
			await client.close();
			await service.close();
		});
		const call = async (name: string, input: Record<string, unknown> = {}) => {
			const r = await client.callTool({
				name,
				arguments: { sceneId: scene.sceneId, ...input },
			});
			if (r.isError) throw Error(JSON.stringify(r.content).slice(0, 600));
			return r.structuredContent as {
				candidate: Candidate;
				requestId: string;
				run: PrintRun;
				reviewUrl: string;
				saved?: { verified: boolean; glbHash: string; revision: number };
				projects: { id: number; resumeUrl: string }[];
				source?: string;
			};
		};
		return { client, call };
	}
	async function settle(id: string) {
		for (let n = 0; n < 1000; n++) {
			const c = scene.candidates.get(id);
			if (c.status !== "running") return c;
			await Bun.sleep(10);
		}
		throw Error("candidate timed out");
	}
	const edit = (change: Change) =>
		scene.edit({
			baseRevision: scene.read().revision,
			actor: "web",
			change,
			expectations: [],
		});
	return {
		scene,
		get: (path: string) => app.request(`${origin}/api/${path}`),
		post,
		connect,
		settle,
		edit,
		db: db.client,
		...(await connect()),
	};
}
const create = { type: "createProject", title: "卓上スタンド", source: stand };
const proposal = (change: unknown) => ({
	change,
	id: uuid(),
	baseRevision: 1,
	selectedId: null,
});

test("external checkpoints arrive before a proposal, are scoped and do not consume an attempt", async () => {
	const { scene, call, get, settle, edit, post } = await setup();
	const initial = scene.read();
	const versions: number[] = [];
	const off = scene.subscribe((s) => versions.push(s.activityVersion ?? 0));
	const req = {
		id: uuid(),
		baseRevision: 1,
		mode: "new",
		prompt: "private description",
	};
	const { requestId } = await call("request_prepare", req);
	await call("request_prepare", req);
	expect(scene.activity().events.map((e) => e.event.phase)).toEqual([
		"registered",
	]);
	const update = {
		requestId,
		baseRevision: 1,
		message: "背板と台座の寸法を調整中",
	};
	await call("request_progress", update);
	await call("request_progress", update);
	expect((await (await get("activity")).json()).events).toHaveLength(2);
	expect(new Set(versions).size).toBe(3);
	off();
	expect(scene.read()).toEqual(initial);
	expect(scene.listCandidates()).toHaveLength(0);
	expect((await get("activity?sceneId=other")).status).toBe(409);
	expect(
		(await post("activity", { ...update, message: "x".repeat(161) })).status,
	).toBe(400);
	await expect(
		call("request_progress", { ...update, requestId: uuid() }),
	).rejects.toThrow();
	const input = { ...proposal(create), requestId };
	await call("candidate_create", input);
	const c = await settle(input.id);
	expect(c.attempts).toBe(1);
	expect(c.status).toBe("ready");
	await expect(call("request_progress", update)).rejects.toThrow();
	expect(scene.activity().events.map((x) => x.event.phase)).toEqual([
		"ready",
		"measured",
		"checking",
		"building",
		"received",
		"reported",
		"registered",
	]);
	const serialized = JSON.stringify(scene.activity());
	expect(serialized).not.toContain("private description");
	expect(serialized).not.toContain("units(");
	await scene.adopt(c.id, candidateHash.parse(c.hash));
	expect(scene.activity().events[0]?.event).toMatchObject({
		phase: "saved",
		revision: 2,
	});
	expect(scene.activity().events.at(-1)?.event.phase).toBe("registered");
	await edit({ type: "openProject", projectId: 1, revision: 1 });
	expect(scene.activity().events).toHaveLength(0);
	expect(
		(await post("activity", { baseRevision: 1, message: "遅延" })).status,
	).toBe(409);
});

test("the in-flight preview is pinned to a measured attempt and vanishes on cancellation", async () => {
	const reviewing = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const { scene, get, post } = await setup({
		model: "review-fixture",
		async plan() {
			return { assumptions: [], amendments: [], requirements: [], roles: {} };
		},
		async suggest() {
			return { change: { ...create, type: "createProject" }, expectations: [] };
		},
		async review() {
			reviewing.resolve();
			await release.promise;
			return { passed: true, summary: "ok" };
		},
	});
	const id = uuid();
	try {
		await post("assistant", {
			id,
			baseRevision: 1,
			selectedId: null,
			selectedOnly: false,
			newProject: true,
			prompt: "private user content",
		});
		await reviewing.promise;
		const during = scene.activity();
		expect(during.active).toEqual([`candidate-${id}`]);
		expect(during.events.map((e) => e.event.phase)).toEqual([
			"reviewing",
			"measured",
			"checking",
			"building",
			"designing",
			"planning",
			"received",
		]);
		expect(during.events[1]?.event).toMatchObject({ attempt: 1, parts: 3 });
		expect(scene.candidates.get(id).hash).toBeNull();
		const path = `candidates/${id}/preview`;
		const preview = await get(`${path}/1`);
		expect(preview.status).toBe(200);
		expect(
			Buffer.from(await preview.arrayBuffer()).toString("ascii", 1, 4),
		).toBe("PNG");
		expect((await get(`${path}/2`)).status).toBe(404);
		await scene.candidates.end(id, "cancelled");
		expect((await get(`${path}/1`)).status).toBe(404);
	} finally {
		release.resolve();
	}
	await scene.candidates.close();
	expect(scene.activity().events[0]?.event.phase).toBe("cancelled");
	expect(scene.read().revision).toBe(1);
});

test("CLI edits report real geometry and failed edits leave a terminal record", async () => {
	const { scene, post } = await setup();
	const change = { type: "params", values: { wall: 4 } };
	await post("activity", { baseRevision: 1, message: "壁厚を調整" });
	expect(
		(await post("edit", { baseRevision: 1, actor: "cli", change })).status,
	).toBe(200);
	expect(scene.activity().events.map((e) => e.event.phase)).toEqual([
		"saved",
		"measured",
		"checking",
		"building",
		"reported",
	]);
	expect(
		(
			await post("edit", {
				baseRevision: 2,
				actor: "cli",
				change: { type: "replace", source: "invalid_code()" },
			})
		).status,
	).toBe(422);
	expect(scene.activity().events[0]?.event.phase).toBe("failed");
	expect(scene.activity().active).toEqual([]);
	expect(scene.read().revision).toBe(2);
});

test("MCP request retries accept reordered role keys and reject changed roles", async () => {
	const { call } = await setup();
	const request = {
		id: uuid(),
		mode: "new",
		baseRevision: 1,
		prompt: "卓上スタンド",
	};
	const send = (roles: Record<string, string>) =>
		call("request_prepare", { ...request, roles });
	const first = await send({ rest: "背板", base: "台座" });
	expect(await send({ base: "台座", rest: "背板" })).toEqual(first);
	await expect(send({ base: "別の部品", rest: "背板" })).rejects.toThrow();
});

test("MCP candidate retries ignore parameter order without allowing a duplicate failed attempt", async () => {
	const { call, settle, edit } = await setup();
	await edit({ type: "createProject", title: "台", source: stand });
	const { requestId } = await call("request_prepare", {
		id: uuid(),
		baseRevision: 2,
		mode: "edit",
		prompt: "台座を幅100 mmに",
		requirements: [
			{
				quote: "幅100 mm",
				check: {
					kind: "size",
					part: "base",
					mm: [100, 70, 6],
					toleranceMm: 0.01,
				},
			},
		],
	});
	const send = (id: string, values: Record<string, number>) =>
		call("candidate_create", {
			id,
			requestId,
			baseRevision: 2,
			selectedId: null,
			change: { type: "params", values },
		});
	const id = uuid();
	await send(id, { width: 92, angle: 11 });
	const first = await settle(id);
	expect(first.status).toBe("invalid");
	expect((await send(id, { angle: 11, width: 92 })).candidate).toMatchObject({
		hash: first.hash,
		attempts: 1,
	});
	await expect(send(id, { angle: 11, width: 100 })).rejects.toThrow();
	await expect(send(uuid(), { angle: 11, width: 92 })).rejects.toThrow();
	const next = uuid();
	await send(next, { angle: 11, width: 100 });
	expect(await settle(next)).toMatchObject({ status: "ready", attempts: 2 });
});

test("legacy request hashes still replay the exact input and preserve batch order", async () => {
	const { scene, settle, db } = await setup();
	const changes = [
		{ type: "color", part: "tray", hex: "#aa3300" },
		{ type: "color", part: "tray", hex: "#0033aa" },
	];
	const raw = proposalSchema.parse({
		...proposal({ type: "batch", changes }),
		actor: "cli",
	});
	await scene.propose(raw);
	const first = await settle(raw.id);
	expect(first.status).toBe("ready");
	const reversed = proposalSchema.parse({
		...raw,
		change: { type: "batch", changes: changes.toReversed() },
	});
	expect(() => scene.propose(reversed)).toThrow("別の依頼");
	const requestHash = new Bun.CryptoHasher("sha256")
		.update(JSON.stringify(raw))
		.digest("hex");
	await db.write.execute((tx) =>
		tx
			.update(schema.candidates)
			.set({ requestHash })
			.where(eq(schema.candidates.id, raw.id))
			.run(),
	);
	expect((await scene.propose(raw)).hash).toBe(first.hash);
	expect(() => scene.propose(reversed)).toThrow("別の依頼");
});

test("MCP shows the live title on discovery and the saved title on a pinned revision", async () => {
	const { call, scene } = await setup();
	const original = scene.read();
	await scene.manage({
		id: uuid(),
		baseRevision: original.revision,
		projectId: original.projectId,
		version: original.project.version,
		action: { type: "rename", title: "改名したトレー" },
	});
	expect(scene.read().projectTitle).toBe("改名したトレー");
	expect(await call("scene_read", { summary: true })).toMatchObject({
		projectTitle: "改名したトレー",
	});
	expect(
		await call("scene_read", { revision: original.revision }),
	).toMatchObject({ projectTitle: original.projectTitle });
});

test("a blank modeling candidate is rejected while creating and restoring a blank workspace still works", async () => {
	const { call, settle, scene, edit } = await setup();
	const blank = {
		type: "createProject",
		title: "作業用",
		source: 'units("mm")\n',
	} as const;
	const input = proposal(blank);
	await call("candidate_create", input);
	expect(await settle(input.id)).toMatchObject({
		status: "failed",
		hash: null,
	});
	expect((await edit(blank)).report.parts).toEqual({});
	const base = await edit({ type: "add", shape: "box", name: "body" });
	const remove = {
		...proposal({ type: "remove", part: "body" }),
		baseRevision: base.revision,
	};
	await call("candidate_create", remove);
	expect(await settle(remove.id)).toMatchObject({
		status: "failed",
		hash: null,
	});
	expect(scene.read().revision).toBe(base.revision);
	expect((await edit({ type: "undo" })).report.parts).toEqual({});
	expect((await edit({ type: "redo" })).partIds).toEqual(base.partIds);
});

test("MCP can preview a separate project with a pinned image without changing the open project", async () => {
	const { scene, call, settle, client } = await setup();
	const previous = scene.read();
	const input = proposal(create);
	const result = await call("candidate_create", input);
	expect(result.candidate.id).toBe(input.id);
	expect((await settle(input.id)).status).toBe("ready");
	const uri = `web-blender://scene/${scene.sceneId}/candidates/${input.id}/png`;
	const img = (await client.readResource({ uri })).contents[0];
	expect(img?.mimeType).toBe("image/png");
	expect(scene.read()).toEqual(previous);
	expect(scene.library.list()).toHaveLength(1);
});

test("GLB measurements reject wrong bore diameter, location and a shallow tray floor", async () => {
	const plate = await Bun.file("examples/plate.forma").text();
	const holes: Checks = [-32, 32].flatMap((x) =>
		[-16, 16].map((y) => ({
			kind: "hole" as const,
			part: "plate",
			diameterMm: 6,
			centerMm: [x, y] as [number, number],
			toleranceMm: 0.05,
		})),
	);
	const bad = await evaluate(plate.replace("bore = 4", "bore = 5"), holes, {
		enforceChecks: false,
	});
	expect(bad.report.checks.map((c) => c.passed)).toEqual([
		false,
		false,
		false,
		false,
	]);
	expect(bad.report.checks[0]?.actual).toEqual([5, 5]);
	const result = await evaluate(
		plate.replace("bore = 4", "bore = 6"),
		[
			...holes,
			{
				kind: "hole",
				part: "plate",
				diameterMm: 6,
				centerMm: [-32.5, -16],
				toleranceMm: 0.05,
			},
			{
				kind: "hole",
				part: "absent",
				diameterMm: 6,
				centerMm: [-32, -16],
				toleranceMm: 0.05,
			},
		],
		{ enforceChecks: false },
	);
	expect(result.report.checks.map((c) => c.passed)).toEqual([
		true,
		true,
		true,
		true,
		false,
		false,
	]);
	const tray =
		'units("mm")\ntray = box(110,75,24,z0=0) | cut(box(102,67,24,z0=3))\n';
	const checks: Checks = [
		{ kind: "tray", part: "tray", wallMm: 4, bottomMm: 4, toleranceMm: 0.05 },
	];
	expect(
		(await evaluate(tray, checks, { enforceChecks: false })).report.checks[0]
			?.actual,
	).toEqual([3, 4, 4, 4, 4]);
	expect(
		(await evaluate(tray.replace("z0=3", "z0=4"), checks)).report.checks[0]
			?.passed,
	).toBe(true);
});

test("tray checks measure the wall and floor locally, excluding projecting feet and rims", async () => {
	const check = {
		kind: "tray",
		part: "tray",
		wallMm: 4,
		bottomMm: 4,
		toleranceMm: 0.05,
	} as const;
	for (const [hull, bottomMm, wallMm] of [
		["box(110,75,4,z0=0) | add(box(106,71,20,z0=4))", 4, 2],
		["box(110,75,24,z0=0) | cut(box(90,50,4,z0=-2))", 2, 4],
	] as const) {
		const source = `units("mm")\ntray = ${hull} | cut(box(102,67,24,z0=4))\n`;
		const { report } = await evaluate(
			source,
			[check, { ...check, wallMm, bottomMm }],
			{ enforceChecks: false },
		);
		expect(report.checks[0]?.actual).toEqual([
			bottomMm,
			wallMm,
			wallMm,
			wallMm,
			wallMm,
		]);
		expect(report.checks.map((c) => c.passed)).toEqual([false, true]);
	}
});

test("an old tray preview with an optimistic thickness report cannot be committed", async () => {
	const { scene, db, settle } = await setup();
	const source =
		'units("mm")\ntray = box(110,75,4,z0=0) | add(box(106,71,20,z0=4)) | cut(box(102,67,24,z0=4))\n';
	const raw = proposalSchema.parse({
		...proposal({ ...create, source }),
		actor: "cli",
	});
	const expected = {
		kind: "tray",
		part: "tray",
		bottomMm: 4,
		wallMm: 4,
		toleranceMm: 0.05,
	} as const;
	// Produce a correctly hashed legacy preview using the original box estimate.
	const old = candidateStore(db, {
		async prepare() {
			const { glb, png, report, engine, sourceHash } = await evaluate(source);
			report.checks = [{ expected, actual: [4, 4, 4, 4, 4], passed: true }];
			return {
				glb,
				png,
				label: "旧案",
				payload: {
					engine,
					sourceHash,
					source,
					report,
					outsideScope: [],
					design: { ...emptyDesign, partIds: { tray: "part-2-tray" } },
				},
			};
		},
		notify() {},
		adopted() {},
	});
	close.push(() => old.close());
	await old.start(raw, null);
	const c = await settle(raw.id);
	expect(c.status).toBe("ready");
	await expect(
		scene.adopt(raw.id, candidateHash.parse(c.hash)),
	).rejects.toThrow("再評価");
	expect(scene.read().revision).toBe(1);
});

test("a partial step update keeps the placement, dimensions and retained boolean tool", async () => {
	const { edit } = await setup();
	const add = { type: "add", shape: "box", name: "cutter" } as const;
	await edit({ ...add, sizeMm: [4, 5, 12], atMm: [10, 12, 5] });
	const resized = await edit({
		type: "updateStep",
		index: 0,
		step: { ...add, sizeMm: [8, 5, 12] },
	});
	expect(resized.report.parts.cutter?.bbox_min).toEqual([6, 9.5, -1]);
	const moved = await edit({
		type: "updateStep",
		index: 0,
		step: { ...add, atMm: [5, 10, 5] },
	});
	expect(moved.report.parts.cutter?.size).toEqual([8, 5, 12]);
	const operation = { type: "boolean", part: "tray", tool: "cutter" } as const;
	await edit({ ...operation, operation: "cut", keepTool: true });
	const updated = await edit({
		type: "updateStep",
		index: 1,
		step: { ...operation, operation: "add" },
	});
	expect(updated.partIds.cutter).toBe(moved.partIds.cutter);
});

test("earlier steps accept the current stable ID after a rename but cannot switch parts", async () => {
	const { scene, edit } = await setup();
	const part = partId.parse(scene.read().partIds.tray);
	await edit({
		type: "batch",
		changes: [
			{ type: "translate", part, deltaMm: [0, 0, 5] },
			{ type: "rename", part, name: "container" },
			{ type: "add", name: "foot", shape: "box" },
		],
	});
	const update = (part: string) =>
		edit({
			type: "updateStep",
			index: 0,
			step: { type: "translate", part, deltaMm: [0, 0, 8] },
		});
	await expect(update("foot")).rejects.toThrow("部品は変更できません");
	const next = await update(part);
	expect(next.partIds.container).toBe(part);
	expect(next.steps[0]).toMatchObject({ part: "tray" });
	expect(next.report.parts.container?.bbox_min[2]).toBe(8);
});

test("reusing a renamed part's old name in a draft cannot bypass its scope", async () => {
	const { call, settle, scene } = await setup();
	const source = (name: string) =>
		`units("mm")\n${name} = box(20,20,10,z0=0)\n`;
	const a = proposal({ ...create, source: source("body") });
	await call("candidate_create", a);
	const first = await settle(a.id);
	const branch = async (
		parent: Candidate,
		change: unknown,
		scope?: string[],
	) => {
		const { requestId } = await call("request_prepare", {
			id: uuid(),
			mode: "edit",
			baseRevision: 1,
			prompt: "調整",
			parent: { id: parent.id, hash: parent.hash },
			scope,
		});
		const input = { ...proposal(change), requestId };
		await call("candidate_create", input);
		return settle(input.id);
	};
	const renamed = await branch(first, {
		type: "replace",
		source: source("frame"),
		renames: { body: "frame" },
	});
	expect(renamed.status).toBe("ready");
	const add = { type: "add", name: "body", shape: "box" };
	const blocked = await branch(renamed, add, ["frame"]);
	expect(blocked.status).toBe("invalid");
	expect(blocked.outsideScope).toMatchObject([{ name: "body", kind: "added" }]);
	await expect(
		scene.adopt(blocked.id, candidateHash.parse(blocked.hash)),
	).rejects.toThrow();
	const allowed = await branch(renamed, {
		type: "batch",
		changes: [add, { type: "color", part: "body", hex: "#ff0000" }],
	});
	expect(allowed.status).toBe("ready");
	const ids = allowed.context?.partIds;
	expect(ids?.frame).toBe(first.context?.partIds.body);
	expect(partId.parse(ids?.body)).not.toBe(ids?.frame);
	expect(allowed.differences).toMatchObject([{ name: "body", kind: "added" }]);
});

test("MCP branches from immutable drafts, preserves scope, elicits consent and verifies exactly one saved model", async () => {
	const { scene, call, connect, settle, client } = await setup();
	const previous = scene.read();
	async function draft(
		prompt: string,
		change: unknown,
		parent?: Candidate,
		scope?: string[],
	) {
		const request = {
			id: uuid(),
			mode: parent ? "edit" : "new",
			baseRevision: 1,
			prompt,
			parent: parent && { id: parent.id, hash: parent.hash },
			scope,
			...(!parent
				? {
						requirements: [
							{
								quote: "接触",
								check: { kind: "contact", a: "base", b: "rest" },
							},
						],
						roles: { rest: "背板" },
					}
				: {}),
		};
		const { requestId } = await call("request_prepare", request);
		expect((await call("request_prepare", request)).requestId).toBe(requestId);
		const input = { ...proposal(change), requestId };
		await call("candidate_create", input);
		await call("candidate_create", input);
		return settle(input.id);
	}
	const a = await draft("台座と背板は接触", create);
	expect(a.status).toBe("ready");
	const angle = (angle: number) => ({ type: "params", values: { angle } });
	const b = await draft("少し起こす", angle(11), a, ["rest"]);
	expect(b.status).toBe("ready");
	const c = await draft("半分戻す", angle(13), b, ["rest"]);
	expect(c.context?.params.angle).toBe(13);
	expect(c.previous?.params.angle).toBe(11);
	expect(c.report?.parts.rest?.bottomCenter).toEqual([0, 10, 6]);
	expect(c.report?.checks[0]?.passed).toBe(true);
	expect(c.differences.map((d) => d.name)).toEqual(["rest"]);
	expect(c.cumulativeDifferences).toHaveLength(3);
	const branch = await draft(
		"受けだけ黒く",
		{ type: "color", part: "lip", hex: "#000000" },
		a,
		["lip"],
	);
	expect(branch.context?.params.angle).toBe(15);
	const outside = await draft(
		"背板だけ",
		{ type: "color", part: "base", hex: "#555555" },
		a,
		["rest"],
	);
	expect(outside.status).toBe("invalid");
	expect(outside.outsideScope[0]?.name).toBe("base");
	expect(scene.read()).toEqual(previous);
	expect((await call("project_list")).projects).toHaveLength(1);
	const key = { id: c.id, hash: c.hash };
	expect(
		(await client.listTools()).tools.some(
			(t) => t.name === "candidate_confirm",
		),
	).toBe(false);
	const reject = await connect(false);
	expect((await reject.call("candidate_confirm", key)).candidate.status).toBe(
		"ready",
	);
	expect(scene.read()).toEqual(previous);
	await scene.candidates.end(a.id, "discarded");
	await scene.candidates.end(b.id, "discarded");
	const replay = { ...proposal(angle(13)), id: c.id, requestId: c.requestId };
	expect((await call("candidate_create", replay)).candidate.hash).toBe(c.hash);
	await expect(
		call("candidate_create", { ...replay, change: angle(14) }),
	).rejects.toThrow();
	const approve = await connect(true);
	const saved = await approve.call("candidate_confirm", key);
	expect(saved.saved).toMatchObject({
		verified: true,
		glbHash: c.glbHash,
		revision: 2,
	});
	expect((await approve.call("candidate_confirm", key)).saved).toEqual(
		saved.saved,
	);
	const resumed = await connect();
	expect((await resumed.call("candidate_read", { id: c.id })).saved).toEqual(
		saved.saved,
	);
	expect(
		(await resumed.call("project_list", { query: "卓上" })).projects[0]
			?.resumeUrl,
	).toContain("project=2");
	expect(
		(await resumed.call("scene_read", { summary: true })).source,
	).toBeUndefined();
	expect(scene.read()).toMatchObject({
		revision: 2,
		projectId: 2,
		undoRevision: null,
		params: { angle: 13 },
	});
	expect(scene.read().history).toHaveLength(1);
	expect(scene.library.list()).toHaveLength(2);
	await expect(
		scene.adopt(branch.id, candidateHash.parse(branch.hash)),
	).rejects.toThrow();
});

test("request goals cannot be skipped on retry, attempts are bounded and amendments keep the previous goal", async () => {
	const { call, scene, settle } = await setup();
	const plate = await Bun.file("examples/plate.forma").text();
	const goal = {
		kind: "hole",
		part: "plate",
		diameterMm: 6,
		centerMm: [32, 16],
		toleranceMm: 0.05,
	};
	const { requestId } = await call("request_prepare", {
		id: uuid(),
		baseRevision: 1,
		mode: "new",
		prompt: "穴径6 mm",
		requirements: [{ check: goal, quote: "穴径6 mm" }],
	});
	const input = (diameter: number) => ({
		...proposal({
			...create,
			source: plate.replace("bore = 4", `bore = ${diameter}`),
		}),
		requestId,
	});
	for (const [index, diameter] of [4, 5, 6].entries()) {
		const op = input(diameter);
		await call("candidate_create", op);
		const c = await settle(op.id);
		expect(c.attempts).toBe(index + 1);
		expect(c.status).toBe(diameter === 6 ? "ready" : "invalid");
		if (c.status !== "ready") {
			await expect(
				scene.adopt(c.id, candidateHash.parse(c.hash)),
			).rejects.toThrow();
			continue;
		}
		const parent = { id: c.id, hash: c.hash };
		const edit = {
			id: uuid(),
			baseRevision: 1,
			mode: "edit",
			parent,
			prompt: "穴径を5 mmに変更",
			amendments: [
				{ index: 0, quote: "5 mm", check: { ...goal, diameterMm: 5 } },
			],
		};
		await expect(
			call("request_prepare", { ...edit, prompt: "少し変えて" }),
		).rejects.toThrow();
		await expect(
			call("request_prepare", {
				...edit,
				parent: { ...parent, hash: "a".repeat(64) },
			}),
		).rejects.toThrow();
		const next = await call("request_prepare", edit);
		const updated = {
			...proposal({ type: "params", values: { bore: 5 } }),
			requestId: next.requestId,
		};
		await call("candidate_create", updated);
		const amended = await settle(updated.id);
		expect(amended.status).toBe("ready");
		expect(amended.brief?.changes[0]?.previous.check).toMatchObject({
			diameterMm: 6,
		});
	}
	await expect(call("candidate_create", input(7))).rejects.toThrow();
	expect(scene.read().revision).toBe(1);
});

test("editing a rotation inside a batch preserves the pivot when changing the base thickness after adoption", async () => {
	const { scene, post, settle } = await setup();
	const a = proposal(create);
	await post("candidates", { ...a, actor: "cli" });
	const first = await settle(a.id);
	const b = proposal({
		type: "batch",
		changes: [
			{ type: "rotate", part: "rest", degrees: [4, 0, 0], pivot: "bottom" },
			{ type: "color", part: "lip", hex: "#0000ff" },
		],
	});
	const change = async (
		parent: Candidate,
		input: ReturnType<typeof proposal>,
	) => {
		const id = uuid();
		expect(
			(
				await post("requests", {
					id,
					mode: "edit",
					prompt: "調整",
					baseRevision: 1,
					parent: { id: parent.id, hash: parent.hash },
				})
			).status,
		).toBe(200);
		expect(
			(await post("candidates", { ...input, actor: "cli", requestId: id }))
				.status,
		).toBe(202);
		return settle(input.id);
	};
	const second = await change(first, b);
	const third = await change(
		second,
		proposal({
			type: "updateStep",
			index: 0,
			step: { type: "rotate", part: "rest", degrees: [2, 0, 0] },
		}),
	);
	expect(third.context?.steps[0]).toMatchObject({ pivot: "bottom" });
	expect(third.context?.steps).toHaveLength(2);
	const flat = await change(
		third,
		proposal({ type: "replace", source: stand }),
	);
	expect(flat.status).toBe("failed");
	await scene.adopt(third.id, candidateHash.parse(third.hash));
	const next = await scene.edit({
		baseRevision: 2,
		actor: "web",
		change: { type: "params", values: { floor: 8 } },
		expectations: [
			{ kind: "bottom", part: "rest", mm: [0, 10, 8], toleranceMm: 0.05 },
			{
				kind: "slope",
				part: "rest",
				axis: "y",
				degrees: 13,
				toleranceDeg: 0.1,
				zMm: [20, 70],
			},
		],
	});
	expect(next.steps).toHaveLength(2);
});

test("assistant freezes the brief once, inspects the candidate and repairs from the original without dropping goals", async () => {
	let plans = 0,
		attempts = 0,
		reviews = 0;
	const plate = await Bun.file("examples/plate.forma").text();
	const { scene, post, settle } = await setup({
		model: "vision-fixture",
		async plan({ scene }) {
			plans++;
			expect(JSON.stringify(scene)).not.toContain("tray");
			return {
				assumptions: ["外形は仮の寸法"],
				roles: { plate: "板" },
				amendments: [],
				requirements: [
					{
						quote: "6 mm",
						check: {
							kind: "hole",
							part: "plate",
							diameterMm: 6,
							centerMm: [32, 16],
							toleranceMm: 0.05,
						},
					},
				],
			};
		},
		async suggest({ feedback, image }) {
			attempts++;
			if (attempts === 2) {
				expect(feedback).toMatchObject({ failed: [{ actual: [5, 5] }] });
				expect(image).toStartWith("data:image/png;base64,");
			}
			if (attempts === 3)
				expect(feedback).toMatchObject({ review: { passed: false } });
			return {
				change: {
					...create,
					type: "createProject",
					source: plate
						.replace("bore = 4", `bore = ${attempts === 1 ? 5 : 6}`)
						.replace("0.45", attempts === 3 ? "0.95" : "0.45"),
				},
				expectations: [],
			};
		},
		async review({ image }) {
			expect(image).toStartWith("data:image/png;base64,");
			reviews++;
			return {
				passed: reviews === 2,
				summary: reviews === 1 ? "色の修正が必要" : "色を修正",
			};
		},
	});
	const id = uuid();
	await post("assistant", {
		id,
		baseRevision: 1,
		selectedId: null,
		selectedOnly: false,
		prompt: "6 mm の穴を開けた赤い板",
		newProject: true,
	});
	const item = await settle(id);
	expect(item.status).toBe("ready");
	expect(item.attempts).toBe(3);
	expect([plans, attempts, reviews]).toEqual([1, 3, 2]);
	const steps = scene
		.activity()
		.events.map((e) => e.event)
		.reverse();
	expect(
		steps.filter((e) => e.phase === "retrying").map((e) => e.attempt),
	).toEqual([1, 2]);
	expect(
		steps.filter((e) => e.phase === "measured").map((e) => e.failed),
	).toEqual([1, 0, 0]);
	expect(steps.at(-1)?.phase).toBe("ready");
	expect(item.report?.checks[0]?.passed).toBe(true);
	expect(scene.read().revision).toBe(1);
});

test("an unchanged failed operation stops with the measured reason and cannot be adopted", async () => {
	let attempts = 0;
	const { scene, post, settle } = await setup({
		model: "fixture",
		async plan() {
			return {
				requirements: [
					{ quote: "接触", check: { kind: "contact", a: "base", b: "rest" } },
				],
				amendments: [],
				assumptions: [],
				roles: {},
			};
		},
		async suggest() {
			attempts++;
			return {
				change: {
					type: "createProject",
					title: "浮いた背板",
					source: stand.replace("move(0, 10, floor)", "move(0, 10, floor+2)"),
				},
				expectations: [],
			};
		},
	});
	const id = uuid();
	await post("assistant", {
		id,
		baseRevision: 1,
		prompt: "台座と背板を接触させて",
		newProject: true,
		selectedOnly: false,
		selectedId: null,
	});
	const item = await settle(id);
	expect(attempts).toBe(2);
	expect(item.attempts).toBe(attempts);
	expect(item.status).toBe("invalid");
	expect(item.report?.checks[0]?.hint).toContain("接触面");
	await expect(
		scene.adopt(id, candidateHash.parse(item.hash)),
	).rejects.toThrow();
	expect(scene.read().revision).toBe(1);
});

test("new requests reject stale works and cannot expand their stored scope", async () => {
	const { call, scene, settle } = await setup();
	const request = {
		id: uuid(),
		mode: "edit",
		projectId: 1,
		baseRevision: 1,
		scope: ["tray"],
		prompt: "トレーだけを変更",
	};
	const { requestId } = await call("request_prepare", request);
	await expect(
		call("candidate_create", {
			...proposal({ type: "params", values: { wall: 5 } }),
			requestId,
			scope: ["other"],
		}),
	).rejects.toThrow();
	const input = {
		...proposal({ type: "params", values: { wall: 4 } }),
		requestId,
	};
	await call("candidate_create", input);
	const candidate = await settle(input.id);
	const newer = await scene.edit({
		baseRevision: 1,
		actor: "web",
		change: { type: "createProject", title: "別作品", source: stand },
		expectations: [],
	});
	await expect(
		call("request_prepare", {
			...request,
			id: uuid(),
			baseRevision: 2,
			scope: ["rest"],
		}),
	).rejects.toThrow();
	await expect(
		call("candidate_create", { ...input, id: uuid() }),
	).rejects.toThrow();
	await expect(
		scene.adopt(input.id, candidateHash.parse(candidate.hash)),
	).rejects.toThrow();
	expect(scene.read()).toEqual(newer);
});

const tShape =
	'units("mm")\nbody = box(8,10,20,z0=0) | add(box(40,10,4,z0=20))\n';
const single = {
	unitMode: "single",
	orientation: { mode: "fixed", rotation: [0, 0, 0, 1] },
};
test("print_check pins a saved version, cancels, resumes and verifies exact downloads without creating a revision", async () => {
	const { scene, call, get, post, connect, edit } = await setup();
	const first = scene.saved(1);
	const pin = `?sceneId=${scene.sceneId}`;
	const input = {
		runId: uuid(),
		revision: 1,
		projectId: first.projectId,
		glbHash: first.glbHash,
		print: { profileId: "fdm" },
	};
	expect((await post("print-runs", input)).status).toBe(400);
	expect((await post("print-runs?sceneId=other", input)).status).toBe(409);
	expect(
		(await post(`print-runs${pin}`, { ...input, glbHash: "a".repeat(64) }))
			.status,
	).toBe(409);
	const head = await call("print_check", input);
	expect(head.run.status).toBe("running");
	expect(head.reviewUrl).toContain(input.runId);
	expect((await call("print_check", input)).run.runId).toBe(input.runId);
	expect(
		(await post(`print-runs${pin}`, { ...input, print: single })).status,
	).toBe(409);
	expect((await call("print_cancel", { runId: input.runId })).run.status).toBe(
		"cancelled",
	);
	const runId = uuid();
	await call("print_check", { ...input, runId });
	await edit({ type: "createProject", title: "T", source: tShape });
	const resumed = await connect();
	let run: PrintRun;
	do {
		await Bun.sleep(50);
		run = (await resumed.call("print_read", { runId })).run;
	} while (run.status === "running");
	expect(run.status).toBe("completed");
	expect(run.revision).toBe(1);
	expect(run.report?.glbHash).toBe(first.glbHash);
	const select = (body: unknown) =>
		post(`print-runs/${runId}/select${pin}`, body);
	expect((await select({ hash: "a".repeat(64), poses: ["+Z"] })).status).toBe(
		409,
	);
	expect((await select({ hash: run.hash, poses: ["+Z", "-Z"] })).status).toBe(
		400,
	);
	const body = { hash: run.hash, poses: ["+Z"] };
	const response = await select(body);
	expect(response.status).toBe(200);
	const selection: PrintSelection = await response.json();
	expect(await (await select(body)).json()).toEqual(selection);
	expect(selection.files).toHaveLength(3);
	for (const file of selection.files) {
		const path = `print/${runId}/${selection.layoutId}/${file.id}${pin}`;
		const data = new Uint8Array(
			await (await get(`revisions/1/${path}`)).arrayBuffer(),
		);
		expect(sha(data)).toBe(file.sha256);
		if (file.id.endsWith("3mf"))
			expect([...read3mf(data).keys()]).toEqual(["tray"]);
		if (file.id.endsWith("json"))
			expect(JSON.parse(new TextDecoder().decode(data))).toMatchObject({
				glbHash: first.glbHash,
				layoutId: selection.layoutId,
				units: [{ count: 1, name: "tray", pose: { poseId: "+Z" } }],
			});
		expect((await get(`revisions/2/${path}`)).status).toBe(404);
	}
	expect(scene.saved(1)).toEqual(first);
	expect(scene.read().revision).toBe(2);
	expect((await call("print_read", { runId })).run.selections).toHaveLength(1);
});
test("fixed assistant receives measured print feedback and preserves required dimensions when choosing the best attempt", async () => {
	const feedback: unknown[] = [];
	const { post, settle, scene } = await setup({
		model: "fixed",
		plan: async () => ({
			roles: {},
			assumptions: [],
			requirements: [
				{
					quote: "幅40",
					check: {
						kind: "span",
						part: "body",
						axis: "x",
						mm: 40,
						toleranceMm: 0.01,
					},
				},
			],
			amendments: [],
		}),
		suggest: async (input) => {
			feedback.push(input.feedback);
			const text =
				feedback.length === 1
					? tShape
					: feedback.length === 2
						? tShape.replace("8,10,20", "24,10,20")
						: 'units("mm")\nbody = box(16,10,20,z0=0)\n';
			return {
				change: { type: "createProject", source: text, title: "幅を固定" },
				expectations: [],
			};
		},
	});
	const id = uuid();
	const r = await post("assistant", {
		id,
		newProject: true,
		baseRevision: 1,
		prompt: "幅40で印刷",
		selectedId: null,
		selectedOnly: false,
		print: single,
	});
	expect(r.ok).toBe(true);
	const candidate = await settle(id);
	expect(candidate.status).toBe("ready");
	expect(feedback).toHaveLength(3);
	expect(feedback[1]).toMatchObject({
		print: { units: [{ poses: [{ peakRiskAreaMm2: 316 }] }] },
	});
	expect(
		candidate.report?.print?.attempts?.map((a) => [a.goalsMet, a.peakMm2]),
	).toEqual([
		[true, 316],
		[true, 156],
		[false, 0],
	]);
	expect(candidate.report?.parts.body?.size[0]).toBe(40);
	expect(
		candidate.report?.print?.units[0]?.poses[0]?.peakRiskAreaMm2,
	).toBeCloseTo(156, 2);
	expect(scene.read().revision).toBe(1);
});
test("external print brief blocks unverified zero, inherits a fixed orientation and commits one inspected revision on confirmation", async () => {
	const { call, settle, scene, connect, post } = await setup();
	const prompt = "幅40、印刷時の向きは固定";
	const request = {
		id: uuid(),
		mode: "new",
		prompt,
		baseRevision: 1,
		print: { ...single, basis: { kind: "prompt", quote: "向きは固定" } },
	};
	expect(
		(
			await post("requests", {
				...request,
				id: uuid(),
				print: { basis: { kind: "prompt", quote: "他の依頼" } },
			})
		).status,
	).toBe(400);
	async function draft(input: unknown) {
		const req = await call("request_prepare", input as Record<string, unknown>);
		const change = { type: "createProject", title: "T", source: tShape };
		const params = { ...proposal(change), requestId: req.requestId };
		await call("candidate_create", params);
		return settle(params.id);
	}
	const invalid = await draft({
		...request,
		id: uuid(),
		prompt: `${prompt}、ゼロ必須`,
		print: { ...request.print, objective: "requireZero" },
	});
	expect(invalid.status).toBe("invalid");
	expect(invalid.report?.print?.verdict).toBe("unknown");
	expect(
		(await post(`candidates/${invalid.id}/adopt`, { hash: invalid.hash }))
			.status,
	).toBe(422);
	const first = await draft(request);
	expect(first.status).toBe("ready");
	const follow = await call("request_prepare", {
		id: uuid(),
		mode: "edit",
		parent: { id: first.id, hash: first.hash },
		prompt: "色を変える",
		baseRevision: 1,
	});
	const child = {
		...proposal({ type: "color", part: "body", hex: "#00bbff" }),
		requestId: follow.requestId,
	};
	await call("candidate_create", child);
	const candidate = await settle(child.id);
	expect(candidate.status).toBe("ready");
	expect(candidate.report?.print?.units[0]?.poses).toHaveLength(1);
	const accepted = await connect(true);
	const key = { id: child.id, hash: candidate.hash };
	expect(scene.read().revision).toBe(1);
	await accepted.call("candidate_confirm", key);
	expect(scene.read().revision).toBe(2);
	expect(scene.read().report.print).toEqual(candidate.report?.print);
	const runId = candidate.report?.print?.runId;
	const run = (await call("print_read", { runId })).run;
	expect(run.revision).toBe(2);
	expect(run.report).toEqual(candidate.report?.print);
	expect(
		(await post(`candidates/${child.id}/adopt`, { hash: key.hash })).ok,
	).toBe(true);
	expect(scene.read().revision).toBe(2);
	const picked = await scene.printing.select(run.runId, {
		hash: run.hash ?? "",
		poses: ["fixed"],
	});
	expect(picked.files).toHaveLength(3);
});

test("a saved print run recovers from interruption, rejects provisional multi-part export and retains alternative placements", async () => {
	const { scene, call, db, edit } = await setup();
	const stopped = uuid();
	await db.write.execute((w) =>
		w
			.insert(schema.printRuns)
			.values({
				id: stopped,
				revision: 1,
				createdAt: Date.now(),
				status: "running",
				signature: "test",
			})
			.run(),
	);
	await scene.printing.recover();
	expect(scene.printing.get(stopped).status).toBe("failed");
	await edit({
		type: "createProject",
		title: "部品",
		source: `${tShape}other = box(3,3,3,z0=0) | move(30,0,0)\n`,
	});
	const original = scene.saved(2);
	async function start(print: object) {
		const runId = uuid();
		await call("print_check", {
			runId,
			revision: 2,
			glbHash: original.glbHash,
			projectId: original.projectId,
			print,
		});
		for (let i = 0; i < 500; i++) {
			const r = scene.printing.get(runId);
			if (r.status === "completed" && r.hash) return { runId, hash: r.hash };
			if (r.error) throw Error(r.error);
			await Bun.sleep(15);
		}
		throw Error("missing inspection");
	}
	const provisional = await start({});
	await expect(
		scene.printing.select(provisional.runId, {
			hash: provisional.hash,
			poses: ["-Z", "+Z"],
		}),
	).rejects.toThrow("印刷単位");
	const { runId, hash } = await start({ unitMode: "separate" });
	for (const direction of ["+Z", "-Z"] as const) {
		const record = await scene.printing.select(runId, {
			hash,
			poses: [direction, "+Z"],
		});
		const manifest = scene.printing.file(
			2,
			runId,
			record.layoutId,
			"print.json",
		);
		const data = JSON.parse(Buffer.from(manifest.bytes).toString());
		expect(data.verdict).toBe(direction === "+Z" ? "warning" : "clear");
		expect(data.units).toHaveLength(2);
		expect(data.files).toHaveLength(4);
	}
	expect(scene.printing.get(runId).selections).toHaveLength(2);
	expect(scene.saved(2)).toEqual(original);
});
test("registered print conditions cannot be bypassed by splitting a protected existing part", async () => {
	const { scene, settle, call } = await setup();
	const req = await call("request_prepare", {
		id: uuid(),
		baseRevision: 1,
		projectId: scene.read().projectId,
		mode: "edit",
		prompt: "分割せずに印刷",
		print: {
			unitMode: "separate",
			basis: { kind: "prompt", quote: "分割せずに印刷" },
		},
	});
	const input = {
		...proposal({
			type: "replace",
			source:
				'units("mm")\ntray = box(20,20,4,z0=0)\nsecond = box(20,20,4,z0=0) | move(30,0,0)\n',
		}),
		requestId: req.requestId,
	};
	await call("candidate_create", input);
	const draft = await settle(input.id);
	expect(draft.status).toBe("invalid");
	expect(draft.report?.print?.blockers).toContain(
		"部品の分割が許可されていません",
	);
	expect(scene.read().revision).toBe(1);
});
