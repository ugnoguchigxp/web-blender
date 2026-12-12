import { resolve } from "node:path";
import { Hono } from "hono";
import type { Studio } from "../modules/scene/service";
import { routes } from "../routes/scene";

export function createApp(scene: Studio, origin: string) {
	const app = new Hono();
	const base = resolve(import.meta.dir, "../..");
	app.use(async (c, next) => {
		const from = c.req.header("origin");
		if (new URL(c.req.url).origin !== origin || (from && from !== origin))
			return c.text("Local workspace only", 403);
		await next();
		c.res.headers.set("Cache-Control", "no-store");
		c.res.headers.set("X-Frame-Options", "DENY");
		c.res.headers.set("X-Content-Type-Options", "nosniff");
		c.res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
	});
	app.route("/api", routes(scene));
	app.get("/", () => new Response(Bun.file(resolve(base, "web/index.html"))));
	app.get(
		"/main.js",
		() => new Response(Bun.file(resolve(base, "dist/main.js"))),
	);
	app.get(
		"/main.css",
		() => new Response(Bun.file(resolve(base, "dist/main.css"))),
	);
	return app;
}
