import { sql } from "drizzle-orm";
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type {
	Brief,
	CandidateRequest,
	CandidateState,
	ModelingRequest,
} from "../../shared/schemas/candidate";
import type { Report } from "../../shared/schemas/scene";
import type { CandidatePayload } from "../modules/scene/candidate-data";
import type { Design } from "../modules/scene/design";

export const projects = sqliteTable("projects", {
	id: integer("id").primaryKey(),
	title: text("title").notNull(),
	latest: integer("latest").notNull(),
	version: integer("version").notNull(),
	deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
	updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});
export const projectRequests = sqliteTable("project_requests", {
	id: text("id").primaryKey(),
	request: text("request").notNull(),
	result: text("result").notNull(),
});

export const revisions = sqliteTable("scene_revisions", {
	revision: integer("revision").primaryKey(),
	projectId: integer("project_id").notNull().default(1),
	projectTitle: text("project_title").notNull().default("作品 1"),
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

export const modelingRequests = sqliteTable("modeling_requests", {
	id: text("id").primaryKey(),
	input: text("input", { mode: "json" }).$type<ModelingRequest>().notNull(),
	brief: text("brief", { mode: "json" }).$type<Brief>().notNull(),
	attempts: integer("attempts").notNull().default(0),
	lastId: text("last_id"),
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
	requestHash: text("request_hash"),
	attempt: integer("attempt"),
	question: text("question"),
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
