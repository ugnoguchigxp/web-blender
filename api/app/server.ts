import { resolve } from "node:path";
import { localAddress } from "../../shared/origin";
import { textureLimit } from "../../shared/schemas/texture";
import { createDbRuntime } from "../db";
import {
	type Assistant,
	configuredAssistant,
} from "../modules/scene/assistant";
import { createEngineProcesses } from "../modules/scene/engine-process";
import { studio } from "../modules/scene/service";
import { localEnv } from "./env";
import { createApp } from "./hono";

export async function serve(assistant?: Assistant) {
	const { origin, port } = localAddress();
	const db = createDbRuntime(localEnv());
	const processes = createEngineProcesses();
	try {
		await db.checkReady();
		const scene = await studio(
			db.client,
			await Bun.file(
				resolve(import.meta.dir, "../../examples/stand.forma"),
			).text(),
			assistant,
			processes,
		);
		await scene.candidates.recover();
		await scene.printing.recover();
		const app = createApp(scene, origin);
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port,
			fetch: app.fetch,
			idleTimeout: 60,
			maxRequestBodySize: textureLimit,
		});
		console.log(origin);
		async function stop() {
			process.off("SIGINT", stop);
			process.off("SIGTERM", stop);
			try {
				await server.stop(true);
				await scene.candidates.close();
				await scene.printing.close();
			} finally {
				await processes.close();
				await db.close();
			}
		}
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
	} catch (e) {
		await processes.close();
		await db.close();
		throw e;
	}
}

if (import.meta.main) await serve(configuredAssistant());
