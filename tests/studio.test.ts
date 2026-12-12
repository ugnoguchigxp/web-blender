import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../api/app/hono";
import { createDbRuntime } from "../api/db";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";
import { studio } from "../api/modules/scene/service";
import type { Change, Signal } from "../shared/schemas/scene";

const initial = await Bun.file("examples/stand.forma").text();
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const finish of cleanup.splice(0).reverse()) await finish();
});
async function setup() {
	const dir = await mkdtemp(join(tmpdir(), "wb-test-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const env = { databaseUrl: join(dir, "test.sqlite") };
	expect((await runSqliteMigrations(env)).applied).toBe(1);
	expect((await runSqliteMigrations(env)).applied).toBe(0);
	const db = createDbRuntime(env);
	cleanup.push(() => db.close());
	await db.checkReady();
	const scene = await studio(db.client, initial);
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
	expect(results.map((r) => r.applied).sort()).toEqual([0, 1]);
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
