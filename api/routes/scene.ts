import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { progressReport } from "../../shared/schemas/activity";
import {
	adoption,
	assistantRequest,
	candidateId,
	modelingRequest,
	proposal,
} from "../../shared/schemas/candidate";
import {
	printHash,
	printProfile,
	selectPrint,
	startPrint,
} from "../../shared/schemas/print";
import { edit, manageProject, select } from "../../shared/schemas/scene";
import { assetId, textureLimit } from "../../shared/schemas/texture";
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
	const limit = (maxSize: number) =>
		bodyLimit({
			maxSize,
			onError: (c) => c.json({ error: "入力が大きすぎます" }, 413),
		});
	app.put("/textures/:kind", limit(textureLimit), async (c) => {
		if (!c.req.query("sceneId"))
			throw new StudioError("sceneId が必要です", 400);
		const kind = z.enum(["png", "uv"]).parse(c.req.param("kind"));
		const mime = kind === "png" ? "image/png" : "application/octet-stream";
		if (c.req.header("content-type") !== mime)
			return c.json({ error: "素材の形式が不正です" }, 415);
		return c.json(
			await scene.assets.put(kind, Buffer.from(await c.req.arrayBuffer())),
		);
	});
	app.use(limit(inputLimit));
	app.get("/textures/:hash", (c) => {
		if (!c.req.query("sceneId"))
			throw new StudioError("sceneId が必要です", 400);
		const bytes = scene.assets.get(assetId.parse(c.req.param("hash")), "png");
		return new Response(new Uint8Array(bytes), {
			headers: { "content-type": "image/png" },
		});
	});
	app.get("/scene", (c) => c.json(scene.read()));
	const pinPrint = (c: Context) => {
		if (!c.req.query("sceneId"))
			throw new StudioError("印刷検査には sceneId が必要です", 400);
	};
	app.get("/print-profiles", (c) => {
		pinPrint(c);
		return c.json([
			{
				id: "fdm",
				title: "FDM 形状比較（仮設定）",
				profile: printProfile.parse({}),
				evidence: "geometry",
			},
		]);
	});
	app.post("/print-runs", async (c) => {
		pinPrint(c);
		return c.json(
			await scene.printing.start(startPrint.parse(await readJson(c))),
			202,
		);
	});
	app.get("/print-runs", (c) => {
		pinPrint(c);
		return c.json(
			scene.printing.list(
				z.coerce.number().int().positive().parse(c.req.query("revision")),
			),
		);
	});
	app.get("/print-runs/:id", (c) => {
		pinPrint(c);
		return c.json(scene.printing.get(candidateId.parse(c.req.param("id"))));
	});
	app.post("/print-runs/:id/cancel", async (c) => {
		pinPrint(c);
		return c.json(
			await scene.printing.cancel(candidateId.parse(c.req.param("id"))),
		);
	});
	app.post("/print-runs/:id/select", async (c) => {
		pinPrint(c);
		return c.json(
			await scene.printing.select(
				candidateId.parse(c.req.param("id")),
				selectPrint.parse(await readJson(c)),
				c.req.raw.signal,
			),
		);
	});
	app.get("/revisions/:revision/print/:id/:layout/:file", (c) => {
		pinPrint(c);
		const { bytes, file } = scene.printing.file(
			z.coerce.number().int().positive().parse(c.req.param("revision")),
			candidateId.parse(c.req.param("id")),
			printHash.parse(c.req.param("layout")),
			c.req.param("file"),
		);
		return new Response(new Uint8Array(bytes), {
			headers: {
				"content-type": file.id.endsWith(".json")
					? "application/json"
					: file.id.endsWith(".3mf")
						? "model/3mf"
						: "model/stl",
				"content-disposition": `attachment; filename="${file.filename}"`,
			},
		});
	});
	app.post("/select", async (c) => {
		const { baseRevision, part } = select.parse(await readJson(c));
		return c.json(scene.select(baseRevision, part));
	});
	app.post("/edit", async (c) =>
		c.json(await scene.edit(edit.parse(await readJson(c)))),
	);
	app.get("/projects", (c) => c.json(scene.library.list()));
	app.get("/projects/:id/versions", (c) =>
		c.json(
			scene.library.history(
				z.coerce.number().int().positive().parse(c.req.param("id")),
				z.coerce
					.number()
					.int()
					.positive()
					.optional()
					.parse(c.req.query("before")),
			),
		),
	);
	app.post("/projects/manage", async (c) =>
		c.json(await scene.manage(manageProject.parse(await readJson(c)))),
	);
	app.get("/activity", (c) => c.json(scene.activity()));
	app.post("/activity", async (c) =>
		c.json(await scene.reportProgress(progressReport.parse(await readJson(c)))),
	);
	app.get("/candidates/:id/preview/:attempt", (c) => {
		const png = scene.candidates.preview(
			candidateId.parse(c.req.param("id")),
			z.coerce.number().int().min(1).max(3).parse(c.req.param("attempt")),
		);
		return new Response(new Uint8Array(png), {
			headers: { "content-type": "image/png", "cache-control": "no-store" },
		});
	});
	app.get("/candidates", (c) => c.json(scene.listCandidates()));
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
	app.post("/requests", async (c) =>
		c.json(
			await scene.prepareRequest(modelingRequest.parse(await readJson(c))),
		),
	);
	app.post("/candidates", async (c) =>
		c.json(await scene.propose(proposal.parse(await readJson(c))), 202),
	);
	app.get("/candidates/:id", (c) =>
		c.json(
			scene.candidates.get(
				candidateId.parse(c.req.param("id")),
				c.req.query("source") === "true",
			),
		),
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
	app.get("/revisions/:revision/:format", async (c) => {
		const format = z
			.enum(["glb", "png", "obj", "step", "stl", "3mf"])
			.parse(c.req.param("format"));
		const revision = z.coerce
			.number()
			.int()
			.positive()
			.parse(c.req.param("revision"));
		const bytes =
			format === "glb" || format === "png"
				? scene.file(revision, format)
				: await scene.exportModel(revision, format, c.req.raw.signal);
		return new Response(new Uint8Array(bytes), {
			headers: {
				"content-type": {
					glb: "model/gltf-binary",
					png: "image/png",
					obj: "model/obj",
					stl: "model/stl",
					step: "model/step",
					"3mf": "model/3mf",
				}[format],
				"cache-control": "no-store",
				"content-disposition": `${format === "glb" || format === "png" ? "inline" : "attachment"}; filename="scene-r${revision}.${format}"`,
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
