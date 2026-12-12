import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
	adoption,
	assistantRequest,
	candidateId,
	proposal,
} from "../../shared/schemas/candidate";
import { edit, select } from "../../shared/schemas/scene";
import { StudioError } from "../modules/scene/document";
import { inputLimit } from "../modules/scene/io";
import type { Studio } from "../modules/scene/service";

async function readJson(c: Context): Promise<unknown> {
	try {
		return await c.req.json();
	} catch (e) {
		if (e instanceof SyntaxError) throw new StudioError("JSON が不正です", 400);
		throw e;
	}
}
export function routes(scene: Studio) {
	const app = new Hono();
	app.onError((e, c) => {
		if (e instanceof StudioError)
			return c.json({ error: e.message, detail: e.detail }, e.status);
		if (e instanceof z.ZodError)
			return c.json(
				{ error: "入力を確認してください", detail: e.issues.slice(0, 5) },
				400,
			);
		console.error(e.message);
		return c.json({ error: "内部エラー" }, 500);
	});
	app.use(
		bodyLimit({
			maxSize: inputLimit,
			onError: (c) => c.json({ error: "入力が大きすぎます" }, 413),
		}),
	);
	app.use(async (c, next) => {
		// All reads and writes made by a connected client after discovery pin the database.
		const target = c.req.query("sceneId");
		if (target !== undefined && target !== scene.sceneId)
			throw new StudioError("接続先のシーンが変わりました", 409);
		if (
			c.req.method === "POST" &&
			c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
				"application/json"
		)
			return c.json({ error: "application/json required" }, 415);
		await next();
	});
	app.get("/scene", (c) => c.json(scene.read()));
	app.post("/select", async (c) => {
		const { baseRevision, part } = select.parse(await readJson(c));
		return c.json(scene.select(baseRevision, part));
	});
	app.post("/edit", async (c) =>
		c.json(await scene.edit(edit.parse(await readJson(c)))),
	);
	app.get("/candidates", (c) => c.json(scene.candidates.list()));
	app.get("/assistant", (c) => c.json({ model: scene.assistantModel }));
	app.post("/assistant", async (c) =>
		c.json(
			await scene.ask({
				...assistantRequest.parse(await readJson(c)),
				actor: "assistant",
			}),
			202,
		),
	);
	app.post("/candidates", async (c) =>
		c.json(await scene.propose(proposal.parse(await readJson(c))), 202),
	);
	app.get("/candidates/:id", (c) =>
		c.json(scene.candidates.get(candidateId.parse(c.req.param("id")))),
	);
	app.post("/candidates/:id/adopt", async (c) => {
		const { hash } = adoption.parse(await readJson(c));
		return c.json(
			await scene.adopt(candidateId.parse(c.req.param("id")), hash),
		);
	});
	app.post("/candidates/:id/cancel", async (c) =>
		c.json(
			await scene.candidates.end(
				candidateId.parse(c.req.param("id")),
				"cancelled",
			),
		),
	);
	app.post("/candidates/:id/discard", async (c) =>
		c.json(
			await scene.candidates.end(
				candidateId.parse(c.req.param("id")),
				"discarded",
			),
		),
	);
	app.post("/candidates/:id/rebase", async (c) => {
		const { id, baseRevision } = z
			.strictObject({ id: candidateId, baseRevision: z.int().positive() })
			.parse(await readJson(c));
		return c.json(
			await scene.rebase(
				candidateId.parse(c.req.param("id")),
				id,
				baseRevision,
			),
			202,
		);
	});
	app.get("/candidates/:id/files/:format", (c) => {
		const format = z.enum(["glb", "png"]).parse(c.req.param("format"));
		return new Response(
			new Uint8Array(
				scene.candidates.file(candidateId.parse(c.req.param("id")), format),
			),
			{
				headers: {
					"content-type": format === "glb" ? "model/gltf-binary" : "image/png",
				},
			},
		);
	});
	app.get("/revisions/:revision", (c) =>
		c.json(
			scene.saved(
				z.coerce.number().int().positive().parse(c.req.param("revision")),
			),
		),
	);
	app.get("/revisions/:revision/:format", (c) => {
		const format = z.enum(["glb", "png"]).parse(c.req.param("format"));
		const revision = z.coerce
			.number()
			.int()
			.positive()
			.parse(c.req.param("revision"));
		const bytes = scene.file(revision, format);
		return new Response(new Uint8Array(bytes), {
			headers: {
				"content-type": format === "glb" ? "model/gltf-binary" : "image/png",
				"content-disposition": `inline; filename="scene-r${revision}.${format}"`,
			},
		});
	});
	app.get("/events", (c) =>
		streamSSE(c, async (stream) => {
			// A fresh snapshot on connect also covers dropped events and reconnects.
			const off = scene.subscribe((state) => {
				void stream.writeSSE({ data: JSON.stringify(state) });
			});
			const signal = c.req.raw.signal;
			const heartbeat = setInterval(
				() => void stream.write(": heartbeat\n\n"),
				10000,
			);
			const { promise, resolve } = Promise.withResolvers<void>();
			const finish = () => resolve();
			try {
				stream.onAbort(finish);
				signal.addEventListener("abort", finish, { once: true });
				if (!stream.aborted && !signal.aborted) await promise;
			} finally {
				clearInterval(heartbeat);
				signal.removeEventListener("abort", finish);
				off();
			}
		}),
	);
	return app;
}
