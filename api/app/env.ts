import { resolve } from "node:path";

export type AppEnv = { databaseUrl: string };

// Never implicitly attach to another application's DATABASE_URL.
export function localEnv(): AppEnv {
	return { databaseUrl: resolve(".web-blender/studio.sqlite") };
}
