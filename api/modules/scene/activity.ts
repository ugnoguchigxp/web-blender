import { desc, eq } from "drizzle-orm";
import type {
	Activity,
	ActivityEntry,
	Progress,
} from "../../../shared/schemas/activity";
import type { CandidateRequest } from "../../../shared/schemas/candidate";
import type { Change, Report } from "../../../shared/schemas/scene";
import { type AppDatabase, type AppDatabaseClient, schema } from "../../db";
import { StudioError } from "./document";

const { modelingActivity: log, revisions } = schema;
type Writer = Pick<AppDatabase, "select" | "insert" | "update">;
export type Work = {
	run: string;
	baseRevision: number;
	source: Activity["source"];
	candidateId?: string;
};
export type Track = (step: Progress, preview?: Buffer) => Promise<void>;

export function requestWork(id: string, baseRevision: number): Work {
	return { run: `request-${id}`, baseRevision, source: "external" };
}
export function cliWork(baseRevision: number): Work {
	return { run: `cli-${baseRevision}`, baseRevision, source: "cli" };
}
export function candidateWork(request: CandidateRequest): Work {
	const { id, baseRevision, actor } = request;
	if ("requestId" in request && request.requestId)
		return { ...requestWork(request.requestId, baseRevision), candidateId: id };
	return {
		run: `candidate-${id}`,
		baseRevision,
		source: actor,
		candidateId: id,
	};
}

// Describe actions from the typed operation. Never copy source, prompts or error dumps.
export function operation(change: Change): Progress {
	const result: Progress = { phase: "building", operation: change.type };
	switch (change.type) {
		case "batch":
			result.detail = `${change.changes.length} 件の操作`;
			break;
		case "params":
			result.detail = Object.entries(change.values)
				.slice(0, 3)
				.map(([name, value]) => `${name} → ${value}`)
				.join("、");
			break;
		case "createProject":
			result.detail = change.title;
			break;
		case "updateStep":
			result.detail = `手順 ${change.index + 1}`;
			break;
		case "add":
			result.detail = change.name;
			break;
		default:
			if ("part" in change) result.detail = change.part;
	}
	return result;
}

export function measured(report: Report, outside: number): Progress {
	return {
		phase: "measured",
		parts: Object.keys(report.parts).length,
		checks: report.checks.length,
		failed: report.checks.filter((c) => !c.passed).length,
		outside,
	};
}

export function recordActivity(tx: Writer, work: Work, step: Progress) {
	const { run, baseRevision, source, candidateId } = work;
	const anchor = step.phase === "saved" ? step.revision : baseRevision;
	const row = tx
		.select({ id: revisions.projectId })
		.from(revisions)
		.where(eq(revisions.revision, anchor ?? baseRevision))
		.get();
	if (!row) throw new StudioError("作業の元の版が見つかりません", 409);
	// Until adoption a new project only exists as a draft in the open project.
	if (step.phase === "saved")
		tx.update(log).set({ projectId: row.id }).where(eq(log.run, run)).run();
	tx.insert(log)
		.values({
			projectId: row.id,
			baseRevision,
			run,
			at: Date.now(),
			event: { source, candidateId, ...step },
		})
		.run();
}

export function activityLog(db: AppDatabaseClient) {
	return {
		version: () =>
			db.read
				.select({ seq: log.seq })
				.from(log)
				.orderBy(desc(log.seq))
				.limit(1)
				.get()?.seq ?? 0,
		list(projectId: number): ActivityEntry[] {
			return db.read
				.select({
					seq: log.seq,
					run: log.run,
					at: log.at,
					baseRevision: log.baseRevision,
					event: log.event,
				})
				.from(log)
				.where(eq(log.projectId, projectId))
				.orderBy(desc(log.seq))
				.limit(80)
				.all();
		},
	};
}
