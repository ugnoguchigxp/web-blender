import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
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
