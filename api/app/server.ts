import { resolve } from "node:path";
import { localAddress } from "../../shared/origin";
import { createDbRuntime } from "../db";
import { inputLimit } from "../modules/scene/io";
import { studio } from "../modules/scene/service";
import { localEnv } from "./env";
import { createApp } from "./hono";

const { origin, port } = localAddress();
const db = createDbRuntime(localEnv());
await db.checkReady();
const scene = await studio(
	db.client,
	await Bun.file(resolve(import.meta.dir, "../../examples/stand.forma")).text(),
);
const app = createApp(scene, origin);
const server = Bun.serve({
	hostname: "127.0.0.1",
	port,
	fetch: app.fetch,
	idleTimeout: 60,
	maxRequestBodySize: inputLimit,
});
console.log(origin);
async function stop() {
	await server.stop(true);
	await db.close();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
