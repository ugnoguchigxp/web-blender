import { sql } from "drizzle-orm";
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Report } from "../../shared/schemas/scene";

export const revisions = sqliteTable("scene_revisions", {
	revision: integer("revision").primaryKey(),
	createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	actor: text("actor").notNull(),
	label: text("label").notNull(),
	engine: text("engine").notNull(),
	sourceHash: text("source_hash").notNull(),
	source: text("source").notNull(),
	report: text("report", { mode: "json" }).$type<Report>().notNull(),
	glb: blob("glb", { mode: "buffer" }).notNull(),
	png: blob("png", { mode: "buffer" }).notNull(),
});
