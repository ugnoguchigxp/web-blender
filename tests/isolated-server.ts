import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localEnv } from "../api/app/env";
import { serve } from "../api/app/server";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";

if (!process.env.WB_PORT) throw Error("An isolated WB_PORT is required");
const dir = await mkdtemp(join(tmpdir(), "wb-bridge-"));
process.chdir(dir);
try {
	await runSqliteMigrations(localEnv());
	await serve();
} catch (e) {
	await rm(dir, { recursive: true, force: true });
	throw e;
}
process.once("beforeExit", () => {
	process.chdir(tmpdir());
	return rm(dir, { recursive: true, force: true });
});
