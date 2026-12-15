import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { z } from "zod";
import type {
	manageProject,
	Project,
	ProjectVersion,
	Report,
	Vec,
} from "../../../shared/schemas/scene";
import { type AppDatabase, type AppDatabaseClient, schema } from "../../db";
import { StudioError } from "./document";

const {
	projects: p,
	revisions: r,
	projectRequests: receipts,
	candidates: c,
} = schema;
type Transaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];
type Selection = { id: number; title: string };

function extent(report: Report): Vec | null {
	const parts = Object.values(report.parts);
	if (!parts.length) return null;
	return ([0, 1, 2] as const).map(
		(i) =>
			Math.max(...parts.map((part) => part.bbox_max[i])) -
			Math.min(...parts.map((part) => part.bbox_min[i])),
	) as Vec;
}
export function storeProject(
	tx: Transaction,
	revision: number,
	project?: Selection,
) {
	const id = project?.id ?? 1;
	const stored = tx.select().from(p).where(eq(p.id, id)).get();
	if (!stored) {
		if (id !== revision) throw new StudioError("作品が見つかりません", 409);
		const title = project?.title ?? "作品 1";
		tx.insert(p).values({ id, title, latest: revision, version: 1 }).run();
		return { projectId: id, projectTitle: title };
	}
	if (stored.deleted) throw new StudioError("この作品は削除されています", 409);
	tx.update(p)
		.set({
			latest: revision,
			version: stored.version + 1,
			updatedAt: sql`CURRENT_TIMESTAMP`,
		})
		.where(eq(p.id, id))
		.run();
	return { projectId: id, projectTitle: stored.title };
}

export function projectLibrary(db: AppDatabaseClient) {
	function get(id: number) {
		const item = db.read.select().from(p).where(eq(p.id, id)).get();
		if (!item || item.deleted)
			throw new StudioError("作品が見つかりません", 404);
		return item;
	}
	return {
		get,
		version: () =>
			db.read
				.select({ n: sql<number>`coalesce(sum(${p.version}),0)` })
				.from(p)
				.get()?.n ?? 0,
		current(id: number, report: Report): Project {
			const { title, version, latest, updatedAt } = get(id);
			return { id, title, latest, updatedAt, version, size: extent(report) };
		},
		list(): Project[] {
			return db.read
				.select({
					id: p.id,
					title: p.title,
					latest: p.latest,
					updatedAt: p.updatedAt,
					version: p.version,
					report: r.report,
				})
				.from(p)
				.innerJoin(r, eq(r.revision, p.latest))
				.where(eq(p.deleted, false))
				.orderBy(desc(p.updatedAt), desc(p.latest))
				.all()
				.map(({ report, ...row }) => ({ ...row, size: extent(report) }));
		},
		history(id: number, before?: number): ProjectVersion[] {
			get(id);
			return db.read
				.select({
					revision: r.revision,
					title: r.projectTitle,
					createdAt: r.createdAt,
					report: r.report,
					projectId: r.projectId,
				})
				.from(r)
				.where(
					and(eq(r.projectId, id), before ? lt(r.revision, before) : undefined),
				)
				.orderBy(desc(r.revision))
				.limit(50)
				.all()
				.map(({ report, ...row }) => ({ ...row, size: extent(report) }));
		},
		async manage(input: z.infer<typeof manageProject>, busy: boolean) {
			return db.write.execute((writer) =>
				writer.transaction(
					(tx) => {
						const request = JSON.stringify(input);
						const previous = tx
							.select()
							.from(receipts)
							.where(eq(receipts.id, input.id))
							.get();
						if (previous) {
							if (previous.request !== request)
								throw new StudioError("同じ操作 ID の内容が異なります", 409);
							return JSON.parse(previous.result) as typeof p.$inferSelect;
						}
						const current = tx
							.select({ revision: r.revision, projectId: r.projectId })
							.from(r)
							.orderBy(desc(r.revision))
							.limit(1)
							.get();
						const project = tx
							.select()
							.from(p)
							.where(eq(p.id, input.projectId))
							.get();
						if (
							!current ||
							busy ||
							current.revision !== input.baseRevision ||
							!project ||
							project.deleted ||
							project.version !== input.version
						)
							throw new StudioError(
								"作品が更新されました。一覧を開き直してください",
								409,
							);
						const action = input.action;
						if (
							action.type === "delete" &&
							(current.projectId === project.id ||
								tx
									.select({ id: c.id })
									.from(c)
									.innerJoin(r, eq(c.baseRevision, r.revision))
									.where(
										and(eq(r.projectId, project.id), eq(c.status, "running")),
									)
									.get())
						)
							throw new StudioError("編集中の作品は削除できません", 409);
						const updated = tx
							.update(p)
							.set({
								...(action.type === "rename"
									? { title: action.title }
									: { deleted: true }),
								version: project.version + 1,
								updatedAt: sql`CURRENT_TIMESTAMP`,
							})
							.where(eq(p.id, project.id))
							.returning()
							.get();
						tx.insert(receipts)
							.values({
								id: input.id,
								request,
								result: JSON.stringify(updated),
							})
							.run();
						return updated;
					},
					{ behavior: "immediate" },
				),
			);
		},
		candidateFilter(id: number) {
			return inArray(
				c.baseRevision,
				db.read
					.select({ revision: r.revision })
					.from(r)
					.where(eq(r.projectId, id)),
			);
		},
	};
}
