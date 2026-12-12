import { desc, eq } from "drizzle-orm";
import type { Edit, Scene, Signal } from "../../../shared/schemas/scene";
import { type AppDatabaseClient, schema } from "../../db";
import { modify, parameters, StudioError } from "./document";
import { evaluate } from "./engine";

const r = schema.revisions;
const meta = {
	revision: r.revision,
	actor: r.actor,
	label: r.label,
	createdAt: r.createdAt,
};
const columns = {
	...meta,
	engine: r.engine,
	source: r.source,
	sourceHash: r.sourceHash,
	report: r.report,
};

export async function studio(db: AppDatabaseClient, initialSource: string) {
	const findHead = () =>
		db.read.select(columns).from(r).orderBy(desc(r.revision)).limit(1).get();
	function head() {
		const row = findHead();
		if (!row) throw new StudioError("シーンの初期化に失敗しました", 503);
		return row;
	}
	const listeners = new Set<(s: Signal) => void>();
	let selected: string | null = null;
	let busy: string | null = null;
	let selectionVersion = 0;
	const signal = (): Signal => ({
		revision:
			db.read
				.select({ revision: r.revision })
				.from(r)
				.orderBy(desc(r.revision))
				.limit(1)
				.get()?.revision ?? 0,
		selected,
		busy,
	});
	const notify = (error?: string) => {
		const s = { ...signal(), error };
		for (const fn of listeners) {
			// A failed event consumer must never change the result of a write.
			try {
				fn(s);
			} catch {
				listeners.delete(fn);
			}
		}
		return s;
	};
	const current = (baseRevision: number) => {
		const row = head();
		if (row.revision !== baseRevision)
			throw new StudioError(
				"版が変わりました。最新のシーンを確認してください",
				409,
				{ revision: row.revision },
			);
		return row;
	};
	const commit = async (
		base: number,
		source: string,
		actor: string,
		label: string,
		checks: Edit["expectations"],
	) => {
		// Evaluate outside the SQLite writer. Compare again under the write lock.
		const evaluated = await evaluate(source, checks);
		await db.write.execute((writer) =>
			writer.transaction(
				(tx) => {
					const latest =
						tx
							.select({ revision: r.revision })
							.from(r)
							.orderBy(desc(r.revision))
							.limit(1)
							.get()?.revision ?? 0;
					if (latest !== base)
						throw new StudioError("別の編集が先に保存されました", 409, {
							revision: latest,
						});
					tx.insert(r)
						.values({ revision: base + 1, actor, label, ...evaluated })
						.run();
				},
				{ behavior: "immediate" },
			),
		);
		return evaluated.report.parts;
	};
	if (!findHead()) await commit(0, initialSource, "studio", "シーンを作成", []);
	selected = Object.keys(head().report.parts)[0] ?? null;
	function read(): Scene {
		const row = head();
		return {
			...row,
			params: parameters(row.source),
			selected,
			history: db.read
				.select(meta)
				.from(r)
				.orderBy(desc(r.revision))
				.limit(30)
				.all(),
		};
	}
	return {
		read,
		subscribe(fn: (s: Signal) => void) {
			fn(signal());
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
			};
		},
		select(base: number, part: string | null) {
			const row = current(base);
			if (part !== null && !Object.hasOwn(row.report.parts, part))
				throw new StudioError("部品が見つかりません", 404);
			selected = part;
			selectionVersion++;
			return notify();
		},
		file(revision: number, format: "glb" | "png") {
			const bytes = db.read
				.select({ bytes: r[format] })
				.from(r)
				.where(eq(r.revision, revision))
				.get()?.bytes;
			if (!bytes) throw new StudioError("版が見つかりません", 404);
			return bytes;
		},
		async edit({ baseRevision, actor, change, expectations }: Edit) {
			const row = current(baseRevision);
			if (busy) throw new StudioError("別の編集を評価中です", 409);
			const next =
				change.type === "restore"
					? {
							source: db.read
								.select({ source: r.source })
								.from(r)
								.where(eq(r.revision, change.revision))
								.get()?.source,
							label: `r${change.revision} を復元`,
							focus: undefined,
						}
					: modify(row.source, row.report.parts, change);
			if (!next.source) throw new StudioError("版が見つかりません", 404);
			const before = selectionVersion;
			busy = actor;
			let error: string | undefined;
			try {
				notify();
				const parts = await commit(
					baseRevision,
					next.source,
					actor,
					next.label,
					expectations,
				);
				const focus =
					before === selectionVersion ? (next.focus ?? selected) : selected;
				selected =
					focus === null || Object.hasOwn(parts, focus)
						? focus
						: (Object.keys(parts)[0] ?? null);
				return read();
			} catch (e) {
				error = e instanceof StudioError ? e.message : "編集に失敗しました";
				throw e;
			} finally {
				busy = null;
				notify(error);
			}
		},
	};
}
export type Studio = Awaited<ReturnType<typeof studio>>;
