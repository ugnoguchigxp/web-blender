import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { createApp } from "../api/app/hono";
import { createDbRuntime } from "../api/db";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";
import type { Assistant, Suggestion } from "../api/modules/scene/assistant";
import { evaluate } from "../api/modules/scene/engine";
import { studio } from "../api/modules/scene/service";
import type { Change, Signal } from "../shared/schemas/scene";

import { animationFixture } from "./animation-fixture";

// Integration tests can evaluate several revisions before asserting the final state.
setDefaultTimeout(30_000);

const initial = await Bun.file("examples/stand.forma").text();
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const finish of cleanup.splice(0).reverse()) await finish();
});
async function setup(assistant?: Assistant) {
	const dir = await mkdtemp(join(tmpdir(), "wb-test-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const env = { databaseUrl: join(dir, "test.sqlite") };
	expect((await runSqliteMigrations(env)).applied).toBe(9);
	expect((await runSqliteMigrations(env)).applied).toBe(0);
	const db = createDbRuntime(env);
	cleanup.push(() => db.close());
	await db.checkReady();
	const scene = await studio(db.client, initial, assistant);
	const app = createApp(scene, "http://localhost");
	const post = (path: string, body: unknown) =>
		app.request(`/api/${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	return { scene, app, post, env };
}
test("edits and selection share state, stale and invalid changes leave the pinned version intact", async () => {
	const { scene, app, post, env } = await setup();
	const events: Signal[] = [];
	const off = scene.subscribe((state) => events.push(state));
	expect((await post("select", { baseRevision: 1, part: "rest" })).ok).toBe(
		true,
	);
	expect((await (await app.request("/api/scene")).json()).selected).toBe(
		"rest",
	);
	const original = await (
		await app.request("/api/revisions/1/glb")
	).arrayBuffer();
	const edit = {
		baseRevision: 1,
		actor: "cli",
		change: { type: "params", values: { angle: 25 } },
	};
	const bad = await post("edit", {
		...edit,
		expectations: await Bun.file("examples/stand.json").json(),
	});
	expect(bad.status).toBe(422);
	expect((await bad.json()).detail.checks[3].actual).toBeCloseTo(25, 2);
	expect(scene.read().revision).toBe(1);
	expect((await post("edit", edit)).status).toBe(200);
	expect(scene.read().params.angle).toBe(25);
	expect((await post("edit", edit)).status).toBe(409);
	expect((await post("select", { baseRevision: 1, part: "base" })).status).toBe(
		409,
	);
	expect(
		(
			await post("edit", {
				...edit,
				baseRevision: 2,
				actor: "web",
				change: { type: "restore", revision: 1 },
			})
		).ok,
	).toBe(true);
	expect(scene.read().source).toBe(initial);
	expect(scene.read().revision).toBe(3);
	expect(scene.read().history.map((h) => h.actor)).toEqual([
		"web",
		"cli",
		"studio",
	]);
	expect(
		await (await app.request("/api/revisions/1/glb")).arrayBuffer(),
	).toEqual(original);
	expect(events.some((e) => e.busy === "cli")).toBe(true);
	expect(events.at(-1)?.revision).toBe(3);
	off();
	const another = createDbRuntime(env);
	try {
		expect((await studio(another.client, "bad")).read().revision).toBe(3);
	} finally {
		await another.close();
	}
});
test("add, move, rotate, resize, recolor and remove a named part; concurrent commands do not both commit", async () => {
	const { scene } = await setup();
	const run = (change: Change) =>
		scene.edit({
			baseRevision: scene.read().revision,
			actor: "web",
			expectations: [],
			change,
		});
	const both = await Promise.allSettled([
		run({ type: "add", shape: "box" }),
		run({ type: "add", shape: "sphere" }),
	]);
	expect(both.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
	const part = "box1";
	expect(scene.read().selected).toBe(part);
	const moved = await run({ type: "translate", part, deltaMm: [1, 2, 3] });
	expect(moved.report.parts[part]?.bbox_min).toEqual([51, -10, 3]);
	const scaled = await run({ type: "scale", part, factors: [2, 1, 1] });
	expect(scaled.report.parts[part]?.size).toEqual([48, 24, 24]);
	const rotated = await run({ type: "rotate", part, degrees: [0, 0, 90] });
	expect(rotated.report.parts[part]?.size[1]).toBeCloseTo(48, 4);
	const painted = await run({ type: "color", part, hex: "#ff0000" });
	expect(painted.source).toContain("color(1, 0, 0)");
	const removed = await run({ type: "remove", part });
	expect(Object.keys(removed.report.parts)).toEqual(["base", "lip", "rest"]);
});
test("reject unknown operations, unexpected source commands, wrong origin, stale selection and invalid output", async () => {
	const { post, app, scene } = await setup();
	expect(
		(
			await post("edit", {
				actor: "web",
				baseRevision: 1,
				change: { type: "exec" },
			})
		).status,
	).toBe(400);
	expect(
		(
			await post("edit", {
				actor: "web",
				baseRevision: 1,
				change: { type: "replace", source: "x = bad()" },
			})
		).status,
	).toBe(422);
	expect(
		(await post("select", { baseRevision: 1, part: "notThere" })).status,
	).toBe(404);
	expect((await app.request("/api/revisions/1/abc")).status).toBe(400);
	expect(
		(
			await post("edit", {
				actor: "web",
				baseRevision: 1,
				change: { type: "replace", source: "a=box(1,1,1)\n#\ud800" },
			})
		).status,
	).toBe(400);
	expect(
		(
			await app.request("/api/scene", {
				headers: { Origin: "https://example.org" },
			})
		).status,
	).toBe(403);
	expect(scene.read().revision).toBe(1);
});

test("a selection made during evaluation wins and clearing selection survives a parameter edit", async () => {
	const { scene } = await setup();
	const pending = scene.edit({
		actor: "cli",
		baseRevision: 1,
		change: { type: "add", shape: "box" },
		expectations: [],
	});
	scene.select(1, "lip");
	expect((await pending).selected).toBe("lip");
	scene.select(2, null);
	expect(
		(
			await scene.edit({
				actor: "web",
				baseRevision: 2,
				change: { type: "params", values: { angle: 20 } },
				expectations: [],
			})
		).selected,
	).toBeNull();
});

test("a failed subscriber cannot prevent or disguise a successful commit", async () => {
	const { scene } = await setup();
	const states: Signal[] = [];
	scene.subscribe((s) => {
		if (s.busy) throw new Error("detached");
	});
	scene.subscribe((s) => states.push(s));
	const result = await scene.edit({
		actor: "web",
		baseRevision: 1,
		change: { type: "params", values: { angle: 19 } },
		expectations: [],
	});
	expect(result.revision).toBe(2);
	expect(states.at(-1)).toMatchObject({ revision: 2, busy: null });
});

test("migrations can start concurrently without applying a file twice", async () => {
	const dir = await mkdtemp(join(tmpdir(), "wb-migrations-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const env = { databaseUrl: join(dir, "test.sqlite") };
	const results = await Promise.all([
		runSqliteMigrations(env),
		runSqliteMigrations(env),
	]);
	expect(results.map((r) => r.applied).reduce((total, r) => total + r, 0)).toBe(
		9,
	);
});

test("local responses have consistent headers, malformed input cannot mutate the model", async () => {
	const { app, scene } = await setup();
	for (const path of ["/", "/api/scene", "/api/revisions/1/png"]) {
		const res = await app.request(path);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(res.headers.get("x-frame-options")).toBe("DENY");
	}
	expect((await app.request("http://example.org/api/scene")).status).toBe(403);
	expect(
		(await app.request("/api/edit", { method: "POST", body: "{}" })).status,
	).toBe(415);
	expect(
		(
			await app.request("/api/edit", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{",
			})
		).status,
	).toBe(400);
	expect(scene.read().revision).toBe(1);
});

test("independent SQLite clients cannot both commit changes to the same revision", async () => {
	const { scene, env } = await setup();
	const db = createDbRuntime(env);
	cleanup.push(() => db.close());
	const other = await studio(db.client, initial);
	const results = await Promise.allSettled(
		[scene, other].map((client, i) =>
			client.edit({
				baseRevision: 1,
				actor: "cli",
				expectations: [],
				change: { type: "params", values: { angle: 18 + i } },
			}),
		),
	);
	expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
		status: 409,
	});
	expect(other.read().revision).toBe(2);
	expect(other.read().sourceHash).toBe(scene.read().sourceHash);
});
test("SSE sends current state on connection and releases subscriptions on disconnect", async () => {
	const { scene } = await setup();
	let count = 0;
	const app = createApp(
		{
			...scene,
			subscribe(fn) {
				const off = scene.subscribe(fn);
				count++;
				return () => {
					off();
					count--;
				};
			},
		},
		"http://localhost",
	);
	scene.select(1, "rest");
	const res = await app.request("/api/events");
	const reader = res.body?.getReader();
	if (!reader) throw Error("No event stream");
	const next = async () =>
		JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
	expect(await next()).toMatchObject({
		revision: 1,
		selected: "rest",
		busy: null,
	});
	scene.select(1, null);
	expect(await next()).toMatchObject({ selected: null });
	expect(count).toBe(1);
	await reader.cancel();
	await Promise.resolve();
	expect(count).toBe(0);
});

test("a scoped edit detects collateral changes before saving", async () => {
	const { post, scene } = await setup();
	const checks = await Bun.file("examples/stand.json").json();
	checks[0].mm[0] = 100;
	const request = {
		actor: "cli",
		baseRevision: 1,
		scope: ["base"],
		expectations: checks,
	};
	const refused = await post("edit", {
		...request,
		change: { type: "params", values: { width: 100 } },
	});
	expect(refused.status).toBe(422);
	const { detail } = await refused.json();
	expect(
		detail.outsideScope.map((part: { name: string }) => part.name).sort(),
	).toEqual(["lip", "rest"]);
	expect(scene.read().revision).toBe(1);
	const refusedPivot = await post("edit", {
		...request,
		expectations: [],
		change: { type: "pivot", part: "rest", pivot: "bottom" },
	});
	expect(refusedPivot.status).toBe(422);
	expect((await refusedPivot.json()).detail.outsideScope).toMatchObject([
		{ name: "rest", fields: ["pivot"] },
	]);
	expect(scene.read()).toMatchObject({ revision: 1, pivots: {} });
	const accepted = await post("edit", {
		...request,
		change: {
			type: "replace",
			source: initial.replace("base = box(width,", "base = box(100,"),
		},
	});
	expect(accepted.status).toBe(200);
	const { report } = await accepted.json();
	expect([
		report.parts.base.size[0],
		report.parts.rest.size[0],
		report.parts.lip.size[0],
	]).toEqual([100, 70, 70]);
});

test("a lower edge pivot preserves contact and follows later thickness edits", async () => {
	const { post, scene } = await setup();
	const checks = await Bun.file("examples/stand.json").json();
	checks[3].degrees = 10;
	const rotate = {
		actor: "cli",
		baseRevision: 1,
		scope: ["rest"],
		expectations: checks,
		change: {
			type: "rotate",
			part: "rest",
			degrees: [5, 0, 0],
			pivot: "bottom",
		},
	};
	const rejected = await post("edit", {
		...rotate,
		change: { ...rotate.change, pivot: "center" },
	});
	expect(rejected.status).toBe(422);
	expect(scene.read().revision).toBe(1);
	const success = await post("edit", rotate);
	expect(success.status).toBe(200);
	const first = await success.json();
	expect(first.report.checks[3].actual).toBeCloseTo(10, 2);
	expect(first.report.parts.rest.bbox_min[2]).toBeCloseTo(6, 4);
	expect(first.report.parts.rest.bottomCenter).toEqual([0, 10, 6]);
	checks[0].mm[2] = 8;
	const thicker = await post("edit", {
		actor: "web",
		baseRevision: 2,
		expectations: checks,
		change: { type: "params", values: { floor: 8 } },
	});
	expect(thicker.status).toBe(200);
	const result = await thicker.json();
	expect(result.report.parts.rest.bbox_min[2]).toBeCloseTo(8, 4);
	expect(result.report.parts.rest.bottomCenter).toEqual([0, 10, 8]);
	expect(result.report.checks[3].actual).toBeCloseTo(10, 2);
});

test("persistent conditions and a part ID follow renaming, reopening, and restoration", async () => {
	const { scene, post, env } = await setup();
	const id = scene.read().partIds.rest;
	const base = scene.read().partIds.base;
	expect(id).toBe("part-1-rest");
	const edit = async (change: unknown, status = 200) => {
		const response = await post("edit", {
			actor: "web",
			baseRevision: scene.read().revision,
			change,
		});
		expect(response.status).toBe(status);
		return response.json();
	};
	await edit({
		type: "constraints",
		checks: [{ kind: "contact", a: base, b: id }],
	});
	await edit({ type: "pivot", part: id, pivot: "bottom" });
	const before = scene.read().revision;
	const renamed = await edit({ type: "rename", part: id, name: "back" });
	expect(renamed.partIds.back).toBe(id);
	expect(renamed.selected).toBe("back");
	expect(renamed.constraints[0]).toEqual({ kind: "contact", a: base, b: id });
	expect(renamed.report.checks[0].expected.b).toBe("back");
	await edit({ type: "translate", part: id, deltaMm: [0, 0, 30] }, 422);
	expect(scene.read().revision).toBe(before + 1);
	const another = createDbRuntime(env);
	try {
		const reopened = await studio(another.client, initial);
		expect(reopened.read()).toMatchObject({
			selected: "back",
			pivots: { [id ?? ""]: "bottom" },
		});
	} finally {
		await another.close();
	}
	const restored = await edit({ type: "restore", revision: before });
	expect(restored.partIds.rest).toBe(id);
	expect(restored.selected).toBe("rest");
	expect(restored.report.checks[0].passed).toBe(true);
	await edit({ type: "constraints", checks: [] });
	const moved = await edit({
		type: "translate",
		part: id,
		deltaMm: [0, 0, 30],
	});
	expect(moved.report.isolated).toContain("rest");
});

test("scope compares mesh and material even when dimensions stay unchanged", async () => {
	const { scene, post } = await setup();
	for (const [operation, field] of [
		["cut(cyl(2, 20), at=(20, -24, 11))", "shape"],
		["color(1,0,0)", "material"],
	] as const) {
		const response = await post("edit", {
			actor: "cli",
			baseRevision: 1,
			scope: ["base"],
			change: {
				type: "replace",
				source: `${initial}\nlip=lip | ${operation}`,
			},
		});
		expect(response.status).toBe(422);
		const [difference] = (await response.json()).detail.outsideScope;
		expect(difference.name).toBe("lip");
		expect(difference.fields).toContain(field);
		expect(difference.beforeSizeMm).toEqual(difference.afterSizeMm);
		expect(scene.read().revision).toBe(1);
	}
});

test("migration backfills IDs and keeps existing model files byte-for-byte", async () => {
	const dir = await mkdtemp(join(tmpdir(), "wb-old-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const env = { databaseUrl: join(dir, "legacy.sqlite") };
	const legacy = new Database(env.databaseUrl);
	const stored = await evaluate(initial);
	const report = JSON.stringify(stored.report);
	const withoutLip = JSON.stringify({
		...stored.report,
		parts: { base: stored.report.parts.base, rest: stored.report.parts.rest },
	});
	try {
		legacy.run(await Bun.file("drizzle/0001_scene_revisions.sql").text());
		legacy.run(
			"CREATE TABLE hono_standard_schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)",
		);
		legacy.run(
			"INSERT INTO hono_standard_schema_migrations (filename) VALUES ('0001_scene_revisions.sql')",
		);
		const insert = legacy.query(
			"INSERT INTO scene_revisions (revision,actor,label,engine,source_hash,source,report,glb,png) VALUES (?,'studio','legacy',?,?,?,?,?,?)",
		);
		for (const [i, oldReport] of [report, report, withoutLip, report].entries())
			insert.run(
				i + 1,
				stored.engine,
				stored.sourceHash,
				initial,
				oldReport,
				stored.glb,
				stored.png,
			);
	} finally {
		legacy.close();
	}
	expect((await runSqliteMigrations(env)).applied).toBe(8);
	const db = createDbRuntime(env);
	cleanup.push(() => db.close());
	const scene = await studio(db.client, initial);
	expect(scene.read().partIds).toEqual({
		base: "part-1-base",
		rest: "part-1-rest",
		lip: "part-4-lip",
	});
	expect(scene.file(1, "glb")).toEqual(stored.glb);
	expect(scene.file(4, "png")).toEqual(stored.png);
});

async function settled(
	app: Awaited<ReturnType<typeof setup>>["app"],
	id: string,
) {
	const deadline = Date.now() + 12_000;
	for (;;) {
		const response = await app.request(`/api/candidates/${id}`);
		expect(response.status).toBe(200);
		const candidate = await response.json();
		if (candidate.status !== "running") return candidate;
		if (Date.now() >= deadline) throw new Error("Candidate did not finish");
		await Bun.sleep(20);
	}
}

test("a candidate never changes the head until its exact artifacts are adopted once", async () => {
	const { app, post, scene } = await setup();
	const id = crypto.randomUUID();
	const request = {
		id,
		baseRevision: 1,
		actor: "cli",
		change: { type: "params", values: { angle: 20 } },
	};
	expect((await post("candidates", request)).status).toBe(202);
	const ready = await settled(app, id);
	expect(ready.status).toBe("ready");
	expect(scene.read().revision).toBe(1);
	expect((await post("candidates", request)).status).toBe(202);
	expect(
		(
			await post("candidates", {
				...request,
				change: { type: "params", values: { angle: 22 } },
			})
		).status,
	).toBe(409);
	expect(
		(await post(`candidates/${id}/adopt`, { hash: "1".repeat(64) })).status,
	).toBe(409);
	const glb = await (
		await app.request(`/api/candidates/${id}/files/glb`)
	).arrayBuffer();
	const results = await Promise.all(
		[1, 2].map(() => post(`candidates/${id}/adopt`, { hash: ready.hash })),
	);
	expect(results.map((r) => r.status)).toEqual([200, 200]);
	for (const response of results)
		expect((await response.json()).revision).toBe(2);
	expect(scene.read().revision).toBe(2);
	expect(scene.read().params.angle).toBe(20);
	expect(
		await (await app.request("/api/revisions/2/glb")).arrayBuffer(),
	).toEqual(glb);
});

test("invalid and cancelled candidates cannot commit; stale ones can be reevaluated", async () => {
	const { app, post, scene } = await setup();
	const id = crypto.randomUUID();
	const request = {
		id,
		baseRevision: 1,
		actor: "cli",
		change: { type: "params", values: { width: 100 } },
		scope: ["base"],
	};
	expect((await post("candidates", request)).status).toBe(202);
	const invalid = await settled(app, id);
	expect(invalid.status).toBe("invalid");
	expect(
		invalid.outsideScope.map((d: { name: string }) => d.name).sort(),
	).toEqual(["lip", "rest"]);
	expect(
		(await post(`candidates/${id}/adopt`, { hash: invalid.hash })).status,
	).toBe(422);
	const cancelled = crypto.randomUUID();
	await post("candidates", { ...request, id: cancelled });
	expect((await post(`candidates/${cancelled}/cancel`, {})).status).toBe(200);
	expect((await settled(app, cancelled)).status).toBe("cancelled");
	expect(scene.read().revision).toBe(1);

	const earlier = crypto.randomUUID();
	await post("candidates", {
		...request,
		id: earlier,
		scope: ["rest"],
		change: { type: "params", values: { angle: 18 } },
	});
	const ready = await settled(app, earlier);
	expect(ready.status).toBe("ready");
	expect(
		(
			await post("edit", {
				actor: "web",
				baseRevision: 1,
				change: { type: "color", part: "base", hex: "#243244" },
			})
		).status,
	).toBe(200);
	expect(
		(await post(`candidates/${earlier}/adopt`, { hash: ready.hash })).status,
	).toBe(409);
	const current = crypto.randomUUID();
	expect(
		(
			await post(`candidates/${earlier}/rebase`, {
				id: current,
				baseRevision: 2,
			})
		).status,
	).toBe(202);
	const latest = await settled(app, current);
	expect(latest.status).toBe("ready");
	expect(latest.baseRevision).toBe(2);
	expect(scene.read().revision).toBe(2);
	expect((await settled(app, earlier)).hash).toBe(ready.hash);
	expect((await post(`candidates/${current}/discard`, {})).status).toBe(200);
	expect(
		(await post(`candidates/${current}/adopt`, { hash: latest.hash })).status,
	).toBe(409);
	expect(scene.read().revision).toBe(2);
});

test("LLM candidates keep the captured part and retry after changes outside that part", async () => {
	const captured: string[] = [];
	const assistant: Assistant = {
		model: "test-model",
		async suggest({ request, feedback }): Promise<Suggestion> {
			captured.push(request.selectedId ?? "");
			if (!feedback)
				return {
					change: { type: "params", values: { width: 100 } },
					expectations: [],
				};
			const { outsideScope } = feedback as {
				outsideScope: Array<{ name: string }>;
			};
			expect(outsideScope.map((d) => d.name).sort()).toEqual(["base", "lip"]);
			return {
				change: { type: "params", values: { angle: 10 } },
				expectations: [],
			};
		},
	};
	const { scene, app, post } = await setup(assistant);
	const id = crypto.randomUUID(),
		selectedId = scene.read().partIds.rest;
	if (!selectedId) throw new Error("No rest part ID");
	const request = {
		id,
		baseRevision: 1,
		selectedOnly: true,
		selectedId,
		prompt: "この板を起こして",
	};
	expect((await post("assistant", request)).status).toBe(202);
	scene.select(1, "base");
	const candidate = await settled(app, id);
	expect(candidate.status).toBe("ready");
	expect(candidate.selectedId).toBe(selectedId);
	expect(captured).toEqual([selectedId, selectedId]);
	expect(scene.read().revision).toBe(1);
	expect(
		(await post(`candidates/${id}/adopt`, { hash: candidate.hash })).status,
	).toBe(200);
	expect(scene.read().selected).toBe("base");
	expect(scene.read().params.angle).toBe(10);
});

test("stopping generation aborts the provider and never writes a revision", async () => {
	const { resolve, promise } = Promise.withResolvers<void>();
	const { scene, app, post } = await setup({
		model: "test-model",
		async suggest(_input, signal) {
			resolve();
			await Bun.sleep(1);
			await new Promise<void>((_, reject) => {
				if (signal.aborted) reject(signal.reason);
				else
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					});
			});
			throw new Error("The aborted provider cannot return an edit");
		},
	});
	const id = crypto.randomUUID();
	const response = await post("assistant", {
		id,
		baseRevision: 1,
		selectedId: null,
		selectedOnly: false,
		prompt: "案を作る",
	});
	expect(response.status).toBe(202);
	await promise;
	expect((await post(`candidates/${id}/cancel`, {})).status).toBe(200);
	expect((await settled(app, id)).status).toBe("cancelled");
	expect(scene.read().revision).toBe(1);
});

test("undo and redo create revisions and a new edit clears the redo branch", async () => {
	const { scene, post } = await setup();
	const edit = async (change: unknown, status = 200) => {
		const response = await post("edit", {
			actor: "web",
			baseRevision: scene.read().revision,
			change,
		});
		expect(response.status).toBe(status);
		return response.json();
	};
	expect(scene.read().undoRevision).toBeNull();
	const initialGlb = scene.file(1, "glb");
	await edit({ type: "params", values: { angle: 20 } });
	await edit({ type: "params", values: { angle: 25 } });
	const undone = await edit({ type: "undo" });
	expect(undone).toMatchObject({
		revision: 4,
		redoRevision: 3,
		params: { angle: 20 },
	});
	expect((await edit({ type: "undo" })).params.angle).toBe(15);
	expect((await edit({ type: "redo" })).params.angle).toBe(20);
	expect((await edit({ type: "redo" })).params.angle).toBe(25);
	await edit({ type: "undo" });
	await edit({ type: "params", values: { angle: 30 } });
	await edit({ type: "redo" }, 409);
	expect(scene.read().params.angle).toBe(30);
	expect(scene.file(1, "glb")).toEqual(initialGlb);
});

test("reordering two independent operations saves the recipe and its verified geometry", async () => {
	const { scene, post } = await setup();
	const run = async (change: unknown) => {
		const response = await post("edit", {
			actor: "web",
			baseRevision: scene.read().revision,
			change,
		});
		expect(response.status).toBe(200);
	};
	await run({ type: "new" });
	expect(scene.read().report.parts).toEqual({});
	await run({
		type: "add",
		shape: "box",
		name: "box",
		sizeMm: [20, 18, 16],
		atMm: [0, 0, 8],
	});
	await run({
		type: "bevel",
		part: "box",
		edges: "vertical",
		widthMm: 2,
		segs: 4,
	});
	await run({
		type: "align",
		part: "box",
		axis: "z",
		anchor: "min",
		valueMm: 3,
	});
	const before = scene.read();
	await run({ type: "reorder", from: 2, to: 1 });
	expect(scene.read().steps.map((step) => step.type)).toEqual([
		"add",
		"align",
		"bevel",
	]);
	expect(scene.read().sourceHash).not.toBe(before.sourceHash);
	expect(scene.read().report.parts.box?.bbox_min[2]).toBeCloseTo(3, 8);
	expect(scene.read().partIds.box).toBe(before.partIds.box);
});

test("successive translations only report a position change", async () => {
	const { post, scene } = await setup();
	for (const dx of [4, -2]) {
		const response = await post("edit", {
			actor: "web",
			baseRevision: scene.read().revision,
			scope: ["lip"],
			change: { type: "translate", part: "lip", deltaMm: [dx, 0, 0] },
		});
		expect(response.status).toBe(200);
		expect((await response.json()).differences).toMatchObject([
			{ name: "lip", fields: ["position"] },
		]);
	}
	expect(scene.read().report.parts.lip?.bbox_min[0]).toBeCloseTo(-33, 6);
});

test("client pins scene, exact mesh and utterance focus across reloads", async () => {
	const { scene, post, app, env } = await setup();
	const { sceneId, partIds } = scene.read();
	const other = await setup();
	expect(sceneId).not.toBe(other.scene.sceneId);
	const original = scene.saved(1);
	const events: Signal[] = [];
	const off = scene.subscribe((s) => events.push(s));
	const id = crypto.randomUUID();
	const input = {
		id,
		actor: "web",
		baseRevision: 1,
		selectedId: partIds.rest,
		scope: [partIds.rest],
		change: { type: "params", values: { angle: 10 } },
		expectations: [
			{
				kind: "slope",
				part: "rest",
				axis: "y",
				zMm: [20, 70],
				degrees: 10,
				toleranceDeg: 0.1,
			},
			{ kind: "contact", a: "base", b: "rest" },
		],
	};
	const pin = `?sceneId=${sceneId}`;
	expect((await other.post(`candidates${pin}`, input)).status).toBe(409);
	expect(
		(await post(`candidates${pin}`, { ...input, scope: [partIds.lip] })).status,
	).toBe(409);
	const wrongPart = crypto.randomUUID();
	expect(
		(
			await post(`candidates${pin}`, {
				...input,
				id: wrongPart,
				scope: undefined,
				expectations: [],
				change: { type: "translate", part: "lip", deltaMm: [1, 0, 0] },
			})
		).status,
	).toBe(202);
	expect((await settled(app, wrongPart)).status).toBe("invalid");
	expect(
		(await post(`candidates${pin}`, { ...input, selectedId: "part-1-missing" }))
			.status,
	).toBe(409);
	scene.select(1, "lip");
	expect((await post(`candidates${pin}`, input)).status).toBe(202);
	const result = await settled(app, id);
	expect(result.selectedId).toBe(partIds.rest);
	expect(result.status).toBe("ready");
	expect(result.differences.map((d: { id: string }) => d.id)).toEqual([
		partIds.rest,
	]);
	expect(
		(await post(`candidates${pin}`, { ...input, selectedId: null })).status,
	).toBe(409);
	expect(
		(await post(`candidates/${id}/adopt${pin}`, { hash: result.hash })).ok,
	).toBe(true);
	expect(events.at(-1)).toMatchObject({ sceneId, revision: 2 });
	off();
	const db = createDbRuntime(env);
	cleanup.push(() => db.close());
	const reopened = await studio(db.client, "unused");
	expect(reopened.saved(1)).toEqual(original);
	const saved = await (await app.request(`/api/revisions/2${pin}`)).json();
	expect(saved.glbHash).toBe(
		new Bun.CryptoHasher("sha256")
			.update(reopened.file(2, "glb"))
			.digest("hex"),
	);
	expect(saved.report.checks[0].actual).toBeCloseTo(10, 1);
	expect(saved.report.checks[1].actual).toBe("FlushContact");
	expect(saved.params.angle).toBe(10);
	expect((await app.request(`/api/revisions/3${pin}`)).status).toBe(404);
});

test("independent projects retain historical files, titles, navigation, versions and deletion receipts", async () => {
	const { scene, app, post } = await setup();
	const original = scene.file(1, "glb");
	const change = async (change: Change, status = 200) => {
		const result = await post("edit", {
			actor: "web",
			baseRevision: scene.read().revision,
			change,
		});
		expect(result.status).toBe(status);
	};
	await change({ type: "params", values: { angle: 20 } });
	const a = scene.read();
	const id = crypto.randomUUID();
	await post("candidates", {
		id,
		actor: "web",
		baseRevision: 2,
		selectedId: null,
		change: {
			type: "createProject",
			title: "作品 1",
			source: 'units("mm")\nrest = box(10,20,30, z0=0)',
		},
	});
	const candidate = await settled(app, id);
	expect(candidate.status).toBe("ready");
	expect(scene.library.list()).toHaveLength(1);
	expect(
		(await post(`candidates/${id}/adopt`, { hash: candidate.hash })).ok,
	).toBe(true);
	const b = scene.read();
	expect(b.projectId).not.toBe(a.projectId);
	expect(b.history).toHaveLength(1);
	expect(b.undoRevision).toBeNull();
	expect(b.partIds.rest).not.toBe(a.partIds.rest);
	await change({ type: "restore", revision: 1 }, 409);
	await change({ type: "undo" }, 409);
	const rename = {
		id: crypto.randomUUID(),
		baseRevision: b.revision,
		projectId: a.projectId,
		version: a.project.version,
		action: { type: "rename", title: "スタンド" },
	};
	expect((await post("projects/manage", rename)).status).toBe(200);
	expect((await post("projects/manage", rename)).status).toBe(200);
	expect(
		(await post("projects/manage", { ...rename, id: crypto.randomUUID() }))
			.status,
	).toBe(409);
	const list = await (await app.request("/api/projects")).json();
	expect(list).toHaveLength(2);
	expect(list.find((item: { id: number }) => item.id === 1).title).toBe(
		"スタンド",
	);
	expect(
		await (await app.request("/api/projects/1/versions?before=2")).json(),
	).toMatchObject([{ revision: 1, title: "作品 1" }]);
	await change(
		{ type: "openProject", projectId: a.projectId, revision: 1 },
		409,
	);
	await change({
		type: "openProject",
		projectId: a.projectId,
		revision: a.revision,
	});
	expect(scene.read().project.title).toBe("スタンド");
	expect(scene.read().params.angle).toBe(20);
	expect(scene.read().history.map((h) => h.revision)).toEqual([4, 2, 1]);
	expect(scene.read().undoRevision).toBe(1);
	await change({ type: "restore", revision: 1 });
	expect(scene.file(5, "glb")).toEqual(original);
	const del = {
		...rename,
		id: crypto.randomUUID(),
		baseRevision: 5,
		action: { type: "delete" },
	};
	expect(
		(
			await post("projects/manage", {
				...del,
				version: scene.read().project.version,
			})
		).status,
	).toBe(409);
	const remove = { ...del, projectId: b.projectId, version: b.project.version };
	expect((await post("projects/manage", remove)).status).toBe(200);
	expect((await post("projects/manage", remove)).status).toBe(200);
	expect(scene.library.list()).toHaveLength(1);
	expect(scene.saved(3).source).toContain("10,20,30");
	await change({ type: "openProject", projectId: 3, revision: 3 }, 404);
});

test("revision exports are pinned to the original geometry in every format", async () => {
	const { app, scene } = await setup();
	await scene.edit({
		baseRevision: 1,
		actor: "web",
		change: { type: "new" },
		expectations: [],
	});
	const bytes = async (format: string) => {
		const response = await app.request(`/api/revisions/1/${format}`);
		expect(response.status).toBe(200);
		return Buffer.from(await response.arrayBuffer());
	};
	expect(await bytes("glb")).toEqual(scene.file(1, "glb"));
	expect(await bytes("png")).toEqual(scene.file(1, "png"));
	const stl = await bytes("stl");
	expect(stl.length).toBe(84 + 50 * stl.readUInt32LE(80));
	const parts = Object.values(scene.saved(1).report.parts);
	expect(stl.readUInt32LE(80)).toBe(parts.reduce((sum, p) => sum + p.tris, 0));
	const obj = (await bytes("obj")).toString();
	expect(obj).toContain("o rest");
	expect(obj).toContain("o base");
	const vertices = obj
		.split("\n")
		.filter((v) => v.startsWith("v "))
		.map((v) => v.trim().split(/\s+/).slice(1).map(Number));
	expect(vertices.length).toBeGreaterThan(0);
	for (const i of [0, 1, 2] as const) {
		const coordinates = vertices.map((v) => {
			const n = v[i];
			if (n === undefined || !Number.isFinite(n))
				throw new Error("Invalid OBJ vertex coordinate");
			return n;
		});
		expect(Math.min(...coordinates)).toBeCloseTo(
			Math.min(...parts.map((p) => p.bbox_min[i])),
			3,
		);
		expect(Math.max(...coordinates)).toBeCloseTo(
			Math.max(...parts.map((p) => p.bbox_max[i])),
			3,
		);
	}
	const step = (await bytes("step")).toString();
	expect(step).toContain("ISO-10303-21");
	expect(step).toContain("PLANE");
	const zip = await bytes("3mf");
	expect(zip.readUInt32LE()).toBe(0x04034b50);
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	expect(end).toBeGreaterThan(0);
	let model = "";
	for (let i = zip.readUInt32LE(end + 16); i < end; ) {
		expect(zip.readUInt32LE(i)).toBe(0x02014b50);
		const n = zip.readUInt16LE(i + 28);
		if (zip.toString("utf8", i + 46, i + 46 + n) === "3D/3dmodel.model") {
			const start = zip.readUInt32LE(i + 42);
			const offset =
				start +
				30 +
				zip.readUInt16LE(start + 26) +
				zip.readUInt16LE(start + 28);
			const data = zip.subarray(offset, offset + zip.readUInt32LE(i + 20));
			model = (
				zip.readUInt16LE(i + 10) === 8 ? inflateRawSync(data) : data
			).toString();
		}
		i += 46 + n + zip.readUInt16LE(i + 30) + zip.readUInt16LE(i + 32);
	}
	expect(model).toContain('unit="millimeter"');
	expect(model).toContain("<mesh>");
	expect(model).toContain("<triangle ");
	expect((await app.request("/api/revisions/2/stl")).status).toBe(422);
});

test("a new chair candidate cannot pass on slope alone when the back misses the seat", async () => {
	const { app, post, scene } = await setup();
	const id = crypto.randomUUID();
	const source = [
		'units("mm")',
		"seat = box(400,400,20,z0=400)",
		"leg1 = box(30,30,400,at=(-170,-170,0),z0=0)",
		"leg2 = box(30,30,400,at=(170,-170,0),z0=0)",
		"leg3 = box(30,30,400,at=(-170,170,0),z0=0)",
		"leg4 = box(30,30,400,at=(170,170,0),z0=0)",
		"back = box(400,20,450,z0=0) | rot(-15,0,0) | move(0,180,450)",
	].join("\n");
	const response = await post("candidates", {
		id,
		actor: "web",
		baseRevision: 1,
		selectedId: null,
		change: { type: "createProject", title: "後傾の椅子", source },
		expectations: [
			{
				kind: "slope",
				part: "back",
				axis: "y",
				zMm: [500, 800],
				degrees: 15,
				toleranceDeg: 0.05,
			},
			{ kind: "contact", a: "seat", b: "back" },
		],
	});
	expect(response.status).toBe(202);
	const item = await settled(app, id);
	expect(item.status).toBe("invalid");
	expect(item.report.checks[0].actual).toBeCloseTo(15, 3);
	expect(item.report.checks[0].passed).toBe(true);
	expect(item.report.checks[1].passed).toBe(false);
	expect(
		(await post(`candidates/${id}/adopt`, { hash: item.hash })).status,
	).toBe(422);
	expect(scene.library.list()).toHaveLength(1);
});

test("a project history continues beyond the most recent fifty revisions", async () => {
	const { scene, env } = await setup();
	const db = new Database(env.databaseUrl);
	try {
		db.exec(`WITH RECURSIVE more(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM more WHERE n<52)
 INSERT INTO scene_revisions(revision,actor,label,engine,source_hash,source,report,design,glb,png)
 SELECT n,actor,label,engine,source_hash,source,report,design,glb,png FROM more, scene_revisions WHERE revision=1;
 UPDATE projects SET latest=52,version=52 WHERE id=1;`);
	} finally {
		db.close();
	}
	expect(scene.read().history).toHaveLength(30);
	const recent = scene.library.history(1);
	expect(recent).toHaveLength(50);
	expect(
		scene.library
			.history(1, recent.at(-1)?.revision)
			.map((item) => item.revision),
	).toEqual([2, 1]);
});
test("texture assets are pinned, validated, embedded and restored by stable part ID", async () => {
	const { scene, app, post, env } = await setup();
	const pin = `?sceneId=${scene.sceneId}`;
	const bytes = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		"base64",
	);
	const put = (body: Buffer, suffix = pin, kind = "png") =>
		app.request(`/api/textures/${kind}${suffix}`, {
			method: "PUT",
			headers: {
				"content-type":
					kind === "png" ? "image/png" : "application/octet-stream",
			},
			body: new Uint8Array(body),
		});
	expect((await put(bytes, "")).status).toBe(400);
	expect((await put(bytes, "?sceneId=invalid")).status).toBe(409);
	expect((await put(bytes.subarray(0, 34))).status).toBe(400);
	expect((await put(Buffer.from("not a png"))).status).toBe(400);
	const first = await put(bytes);
	expect(first.status).toBe(200);
	const { hash } = await first.json();
	expect((await (await put(bytes)).json()).hash).toBe(hash);
	expect(
		Buffer.from(
			await (await app.request(`/api/textures/${hash}${pin}`)).arrayBuffer(),
		),
	).toEqual(bytes);
	const orig = scene.read();
	const initialFile = scene.file(1, "glb");
	const texture = {
		name: "fabric",
		baseColor: hash,
		normal: hash,
		roughnessMap: hash,
		projection: "front",
		normalScale: 0.3,
		roughness: 0.8,
		repeat: 3,
	};
	const change = {
		type: "texture",
		bindings: [
			{ part: "base", texture },
			{ part: "lip", texture },
		],
	};
	const apply = (baseRevision: number, op: unknown, scope?: string[]) =>
		post("edit", { baseRevision, actor: "web", change: op, scope });
	expect((await apply(1, change, ["lip"])).status).toBe(422);
	expect((await apply(1, change)).status).toBe(200);
	expect((await apply(1, change)).status).toBe(409);
	const next = scene.read();
	expect(next.sourceHash).toBe(orig.sourceHash);
	expect(next.differences.map((d) => d.fields)).toEqual([
		["material"],
		["material"],
	]);
	const file = scene.file(2, "glb");
	const model = JSON.parse(
		file.toString("utf8", 20, 20 + file.readUInt32LE(12)),
	);
	expect(model.images).toHaveLength(1);
	expect(file.includes(bytes)).toBe(true);
	expect(scene.file(1, "glb")).toEqual(initialFile);
	expect(
		(await apply(2, { type: "rename", part: "lip", name: "frontLip" }, ["lip"]))
			.status,
	).toBe(200);
	const id = orig.partIds.lip ?? "";
	expect(scene.read().partIds.frontLip).toBe(id);
	expect(scene.read().textures?.[id]?.baseColor).toBe(hash);
	expect(
		(
			await apply(
				3,
				{ type: "texture", bindings: [{ part: id, texture: null }] },
				[id],
			)
		).status,
	).toBe(200);
	expect(scene.read().textures?.[id]).toBeUndefined();
	expect((await apply(4, { type: "undo" })).status).toBe(200);
	const another = createDbRuntime(env);
	try {
		const reopened = await studio(another.client, initial);
		expect(reopened.read().textures?.[id]?.baseColor).toBe(hash);
		expect(reopened.file(5, "glb").includes(bytes)).toBe(true);
	} finally {
		await another.close();
	}
	expect((await apply(5, { type: "new" })).status).toBe(200);
	expect(scene.read().textures).toBeUndefined();
});
test("incompatible or missing texture data leaves the revision untouched", async () => {
	const { scene, post } = await setup();
	const { hash } = await scene.assets.put("uv", Buffer.alloc(40));
	for (const texture of [
		{ baseColor: "a".repeat(64), projection: "front" },
		{ baseColor: hash, projection: "uv", uv: hash },
	]) {
		const result = await post("edit", {
			actor: "cli",
			baseRevision: 1,
			change: {
				type: "texture",
				bindings: [
					{
						part: "lip",
						texture: {
							...texture,
							name: "sample",
							normalScale: 1,
							roughness: 1,
							repeat: 1,
						},
					},
				],
			},
		});
		expect([404, 422]).toContain(result.status);
		expect(scene.read().revision).toBe(1);
	}
});

test("animated snapshots keep embedded controls and original files across undo, redo and opening the project", async () => {
	const { scene, app, post } = await setup();
	const original = scene.file(1, "glb");
	const png = scene.file(1, "png");
	const { profile } = animationFixture();
	const { bytes } = animationFixture({ controls: profile });
	const save = (model: typeof bytes, base = 1, id = 1) =>
		scene.saveAnimation(base, id, model, png, "アニメーション");
	await expect(save(bytes, 1, 2)).rejects.toThrow();
	await expect(save(bytes, 2)).rejects.toThrow();
	await expect(
		save(animationFixture({ external: true }).bytes),
	).rejects.toThrow();
	await expect(
		save(animationFixture({ animate: false }).bytes),
	).rejects.toThrow();
	await expect(save(Buffer.alloc(0))).rejects.toThrow();
	expect(scene.read().revision).toBe(1);
	expect(await save(bytes)).toMatchObject({
		revision: 2,
		projectId: 1,
		engine: "glb@2",
		undoRevision: 1,
		report: {
			parts: {
				Lid: {
					tris: 1,
					watertight: false,
					boundary_edges: 3,
					size: [2000, 0, 2000],
				},
			},
		},
	});
	expect(
		Buffer.from(
			await (await app.request("/api/revisions/2/glb")).arrayBuffer(),
		),
	).toEqual(bytes);
	const change = async (change: Change, status = 200) => {
		const res = await post("edit", {
			baseRevision: scene.read().revision,
			actor: "web",
			change,
		});
		expect(res.status).toBe(status);
	};
	await change({ type: "params", values: { angle: 18 } }, 409);
	await change({ type: "undo" });
	expect(scene.file(3, "glb")).toEqual(original);
	await change({ type: "redo" });
	expect(scene.file(4, "glb")).toEqual(bytes);
	await change({ type: "createProject", title: "別作品", source: initial });
	await change({ type: "openProject", projectId: 1, revision: 4 });
	expect(scene.file(6, "glb")).toEqual(bytes);
	expect(scene.file(6, "png")).toEqual(png);
	expect(scene.file(1, "glb")).toEqual(original);
});
