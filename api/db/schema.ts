import { sql } from "drizzle-orm";
import {
	blob,
	integer,
	primaryKey,
	sqliteTable,
	text,
} from "drizzle-orm/sqlite-core";
import type { Activity } from "../../shared/schemas/activity";
import type {
	Brief,
	CandidateRequest,
	CandidateState,
	ModelingRequest,
} from "../../shared/schemas/candidate";
import type {
	PrintReport,
	PrintRun,
	PrintSelection,
} from "../../shared/schemas/print";
import type { Report } from "../../shared/schemas/scene";
import type { CandidatePayload } from "../modules/scene/candidate-data";
import type { Design } from "../modules/scene/design";

export const textureAssets = sqliteTable("texture_assets", {
	hash: text("hash").primaryKey(),
	kind: text("kind", { enum: ["png", "uv"] }).notNull(),
	bytes: blob("bytes", { mode: "buffer" }).notNull(),
});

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

export const modelingActivity = sqliteTable("modeling_activity", {
	seq: integer("seq").primaryKey(),
	projectId: integer("project_id")
		.notNull()
		.references(() => projects.id),
	baseRevision: integer("base_revision")
		.notNull()
		.references(() => revisions.revision),
	run: text("run").notNull(),
	at: integer("at_ms").notNull(),
	event: text("event", { mode: "json" }).$type<Activity>().notNull(),
});

export const identity = sqliteTable("scene_identity", {
	singleton: integer("singleton").primaryKey(),
	sceneId: text("scene_id").notNull(),
});

export const printRuns = sqliteTable("print_runs", {
	id: text("id").primaryKey(),
	revision: integer("revision")
		.notNull()
		.references(() => revisions.revision),
	signature: text("signature").notNull(),
	status: text("status").$type<PrintRun["status"]>().notNull(),
	report: text("report", { mode: "json" }).$type<PrintReport>(),
	hash: text("hash"),
	error: text("error"),
	createdAt: integer("created_at").notNull(),
});
export const printSelections = sqliteTable(
	"print_selections",
	{
		runId: text("run_id")
			.notNull()
			.references(() => printRuns.id),
		layoutId: text("layout_id").notNull(),
		result: text("result", { mode: "json" }).$type<PrintSelection>().notNull(),
	},
	(table) => [primaryKey({ columns: [table.runId, table.layoutId] })],
);
export const printArtifacts = sqliteTable("print_artifacts", {
	hash: text("hash").primaryKey(),
	bytes: blob("bytes", { mode: "buffer" }).notNull(),
});
