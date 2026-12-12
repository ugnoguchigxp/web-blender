import { localEnv } from "../app/env";
import { runSqliteMigrations } from "./migrate-sqlite";

console.log(JSON.stringify(await runSqliteMigrations(localEnv())));
