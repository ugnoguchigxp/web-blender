import { Database } from "bun:sqlite";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AppEnv } from "../app/env";
import { ensureDatabaseParentDirectory } from "./path";

type MigrationRecord = {
	filename: string;
	applied_at: string;
};

export const MIGRATIONS_TABLE = "hono_standard_schema_migrations";

function checkForeignKeys(client: Database, source: string): void {
	const violations = client.query("PRAGMA foreign_key_check").all();
	if (violations.length > 0) {
		throw new Error(
			`Foreign key violations in ${source}: ${violations.length}`,
		);
	}
}

export async function listSqlMigrations(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
		.map((entry) => entry.name)
		.sort((a, b) => a.localeCompare(b));
}

function ensureMigrationsTable(client: Database): void {
	client.run(`
		CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
			filename text PRIMARY KEY,
			applied_at text NOT NULL DEFAULT CURRENT_TIMESTAMP
		)
	`);
}

function appliedMigrations(client: Database): Set<string> {
	const rows = client
		.query(`SELECT filename, applied_at FROM ${MIGRATIONS_TABLE}`)
		.all() as MigrationRecord[];
	return new Set(rows.map((row) => row.filename));
}

async function applyMigrationFile(
	client: Database,
	migrationsDir: string,
	filename: string,
): Promise<boolean> {
	const fullPath = path.resolve(migrationsDir, filename);
	const sqlText = await readFile(fullPath, "utf8");
	client.run("BEGIN IMMEDIATE");
	try {
		// Another startup can finish the migration while we read the file.
		if (
			client
				.query(`SELECT 1 FROM ${MIGRATIONS_TABLE} WHERE filename = ?`)
				.get(filename)
		) {
			client.run("COMMIT");
			return false;
		}
		client.run(sqlText);
		checkForeignKeys(client, filename);
		client
			.query(`INSERT INTO ${MIGRATIONS_TABLE} (filename) VALUES (?)`)
			.run(filename);
		client.run("COMMIT");
		return true;
	} catch (error) {
		client.run("ROLLBACK");
		throw error;
	}
}

export async function runSqliteMigrations(env: AppEnv): Promise<{
	ok: true;
	total: number;
	applied: number;
	skipped: number;
}> {
	ensureDatabaseParentDirectory(env.databaseUrl);
	const client = new Database(env.databaseUrl, { create: true });
	const migrationsDir = path.resolve(import.meta.dir, "..", "..", "drizzle");

	try {
		client.run("PRAGMA busy_timeout = 5000");
		// Rebuilding a referenced table must not cascade-delete its children.
		// Keep enforcement off on this connection and validate before each commit.
		client.run("PRAGMA foreign_keys = OFF");
		ensureMigrationsTable(client);
		const allMigrations = await listSqlMigrations(migrationsDir);
		const applied = appliedMigrations(client);
		const pending = allMigrations.filter((filename) => !applied.has(filename));

		let count = 0;
		for (const filename of pending) {
			if (await applyMigrationFile(client, migrationsDir, filename)) count++;
		}
		if (count === 0) checkForeignKeys(client, "existing database");

		return {
			ok: true,
			total: allMigrations.length,
			applied: count,
			skipped: allMigrations.length - count,
		};
	} finally {
		client.close();
	}
}
