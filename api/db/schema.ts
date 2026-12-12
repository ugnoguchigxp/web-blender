import { sql } from "drizzle-orm";
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type {
	CandidateRequest,
	CandidateState,
} from "../../shared/schemas/candidate";
import type { Report } from "../../shared/schemas/scene";
import type { CandidatePayload } from "../modules/scene/candidate-data";
import type { Design } from "../modules/scene/design";

export const revisions = sqliteTable("scene_revisions", {
	revision: integer("revision").primaryKey(),
	createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	actor: text("actor").notNull(),
	label: text("label").notNull(),
	engine: text("engine").notNull(),
	sourceHash: text("source_hash").notNull(),
	source: text("source").notNull(),
	report: text("report", { mode: "json" }).$type<Report>().notNull(),
	design: text("design", { mode: "json" }).$type<Design>().notNull(),
	glb: blob("glb", { mode: "buffer" }).notNull(),
	png: blob("png", { mode: "buffer" }).notNull(),
});

export const candidates = sqliteTable("edit_candidates", {
	id: text("id").primaryKey(),
	baseRevision: integer("base_revision")
		.notNull()
		.references(() => revisions.revision),
	selectedId: text("selected_id"),
	actor: text("actor").notNull(),
	request: text("request", { mode: "json" })
		.$type<CandidateRequest>()
		.notNull(),
	status: text("status").$type<CandidateState>().notNull(),
	createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	label: text("label"),
	error: text("error"),
	adoptedRevision: integer("adopted_revision").references(
		() => revisions.revision,
	),
	hash: text("hash"),
	payload: text("payload", { mode: "json" }).$type<CandidatePayload>(),
	glb: blob("glb", { mode: "buffer" }),
	png: blob("png", { mode: "buffer" }),
});

export const candidateEvents = sqliteTable("candidate_events", {
	seq: integer("seq").primaryKey(),
	candidateId: text("candidate_id")
		.notNull()
		.references(() => candidates.id),
});

export const identity = sqliteTable("scene_identity", {
	singleton: integer("singleton").primaryKey(),
	sceneId: text("scene_id").notNull(),
});
