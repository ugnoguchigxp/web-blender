import { and, desc, eq } from "drizzle-orm";
import type { z } from "zod";
import type {
	PrintFile,
	PrintReport,
	PrintRun,
	StartPrint,
	selectPrint,
} from "../../../shared/schemas/print";
import { printVerdict } from "../../../shared/schemas/print";
import type { AppDatabaseClient } from "../../db";
import {
	printArtifacts as artifacts,
	printRuns as runs,
	printSelections as selections,
} from "../../db/schema";
import { recordActivity } from "../scene/activity";
import { StudioError } from "../scene/document";
import { checkPrint, type PrintTarget, prepareOutput } from "./check";
import { sha } from "./formats";

const missing = () => new StudioError("印刷検査が見つかりません", 404);
const mismatch = () =>
	new StudioError("印刷検査の版または内容が一致しません", 409);
export function completed(report: PrintReport) {
	return {
		status: "completed" as const,
		hash: sha(JSON.stringify(report)),
		report,
	};
}
export function printStore(
	db: AppDatabaseClient,
	target: (revision: number) => PrintTarget & { projectId: number },
	notify: () => void,
) {
	const tasks = new Map<
		string,
		{
			controller: AbortController;
			done: Promise<void>;
			projectId: number;
			progress?: PrintRun["progress"];
		}
	>();
	const work = (runId: string, baseRevision: number) => ({
		run: `print-${runId}`,
		baseRevision,
		source: "web" as const,
	});
	function get(runId: string): PrintRun {
		const row = db.read.select().from(runs).where(eq(runs.id, runId)).get();
		if (!row) throw missing();
		const { projectId, sourceHash, glb, source } = target(row.revision);
		if (
			row.report &&
			(row.hash !== sha(JSON.stringify(row.report)) ||
				row.report.runId !== runId ||
				sourceHash !== row.report.sourceHash ||
				sha(source) !== sourceHash ||
				sha(glb) !== row.report.glbHash)
		)
			throw mismatch();
		return {
			runId,
			projectId,
			revision: row.revision,
			status: row.status,
			progress:
				row.status === "running" ? tasks.get(runId)?.progress : undefined,
			report: row.report ?? undefined,
			error: row.error ?? undefined,
			hash: row.hash ?? undefined,
			selections: db.read
				.select()
				.from(selections)
				.where(eq(selections.runId, runId))
				.all()
				.map((s) => s.result),
		};
	}
	async function finish(
		runId: string,
		result:
			| { status: "failed" | "cancelled"; error?: string }
			| ReturnType<typeof completed>,
	) {
		await db.write.execute((w) =>
			w.transaction(
				(tx) => {
					const row = tx.select().from(runs).where(eq(runs.id, runId)).get();
					if (row?.status !== "running") return;
					tx.update(runs).set(result).where(eq(runs.id, runId)).run();
					recordActivity(
						tx,
						work(runId, row.revision),
						result.status === "completed"
							? {
									phase: "printChecked",
									detail: `${result.report.units.length} 部品、${result.report.units.reduce((v, u) => v + u.poses.length, 0)} 通りを比較`,
								}
							: { phase: result.status },
					);
				},
				{ behavior: "immediate" },
			),
		);
		notify();
	}
	async function start(input: StartPrint) {
		const { runId, revision, projectId, glbHash } = input;
		const item = target(revision);
		if (
			projectId !== item.projectId ||
			sha(item.glb) !== glbHash ||
			sha(item.source) !== item.sourceHash
		)
			throw mismatch();
		const signature = sha(JSON.stringify(input));
		const created = await db.write.execute((w) =>
			w.transaction(
				(tx) => {
					const prior = tx.select().from(runs).where(eq(runs.id, runId)).get();
					if (prior) {
						if (signature !== prior.signature) throw mismatch();
						return false;
					}
					if (!Object.keys(item.partIds).length)
						throw new StudioError("空の作品は検査できません");
					tx.insert(runs)
						.values({
							id: runId,
							revision,
							signature,
							status: "running",
							createdAt: Date.now(),
						})
						.run();
					recordActivity(tx, work(runId, revision), { phase: "printingCheck" });
					return true;
				},
				{ behavior: "immediate" },
			),
		);
		if (created) {
			const controller = new AbortController();
			const done = checkPrint(
				item,
				input.print,
				runId,
				controller.signal,
				(progress) => {
					const task = tasks.get(runId);
					if (task) task.progress = progress;
				},
			)
				.then(
					(r) =>
						finish(
							runId,
							controller.signal.aborted
								? { status: "cancelled" }
								: completed(r),
						),
					(e) =>
						finish(
							runId,
							controller.signal.aborted
								? { status: "cancelled" }
								: {
										status: "failed",
										error:
											e instanceof StudioError
												? e.message
												: "印刷検査に失敗しました",
									},
						),
				)
				.catch(() => console.error("印刷検査の結果を保存できません"))
				.finally(() => tasks.delete(runId));
			tasks.set(runId, { controller, done, projectId });
			notify();
		}
		return get(runId);
	}
	async function select(
		runId: string,
		input: z.infer<typeof selectPrint>,
		signal?: AbortSignal,
	) {
		const run = get(runId);
		const report = run.report;
		if (run.hash !== input.hash || run.status !== "completed" || !report)
			throw mismatch();
		if (
			report.blockers.length ||
			report.options.objective !== "minimize" ||
			(report.units.length > 1 && report.options.unitMode !== "separate")
		)
			throw new StudioError("印刷単位と未達条件を確認してください");
		if (input.poses.length !== report.units.length)
			throw new StudioError("全部品の姿勢を指定してください", 400);
		const layoutId = sha(JSON.stringify(input.poses));
		const prior = run.selections.find((s) => s.layoutId === layoutId);
		if (prior) return prior;
		const item = target(run.revision);
		const prefix = `scene-r${run.revision}`;
		const files: PrintFile[] = [],
			data = new Map<string, Buffer>();
		function add(id: string, bytes: Buffer) {
			const hash = sha(bytes);
			files.push({
				id,
				filename: `${prefix}-${id}`,
				sha256: hash,
				bytes: bytes.length,
			});
			data.set(hash, bytes);
		}
		const units = report.units.map((unit, i) => {
			signal?.throwIfAborted();
			const pose = unit.poses.find((p) => p.poseId === input.poses[i]);
			if (!pose || pose.excluded || pose.incomplete)
				throw new StudioError("適用できない印刷姿勢があります");
			const id = `unit${String(i + 1).padStart(2, "0")}`;
			return {
				id,
				name: unit.name,
				partId: unit.partId,
				count: 1,
				pose,
				sampledWallMm: unit.sampledWallMm,
				wallPointMm: unit.wallPointMm,
			};
		});
		const filesByUnit = await prepareOutput(item, report, units, signal);
		for (const [i, { id }] of units.entries()) {
			const bytes = filesByUnit[i];
			if (!bytes) throw mismatch();
			add(`${id}.3mf`, Buffer.from(bytes["3mf"]));
			add(`${id}.stl`, Buffer.from(bytes.stl));
		}
		add(
			"print.json",
			Buffer.from(
				JSON.stringify(
					{
						...report,
						verdict: printVerdict(
							report,
							units.map((u) => u.pose),
						),
						inspectionHash: run.hash,
						units,
						revision: run.revision,
						projectId: run.projectId,
						layoutId,
						unitsOfLength: "mm",
						files,
					},
					null,
					2,
				),
			),
		);
		const result = { layoutId, poses: input.poses, files };
		signal?.throwIfAborted();
		await db.write.execute((w) =>
			w.transaction(
				(tx) => {
					signal?.throwIfAborted();
					const latest = tx.select().from(runs).where(eq(runs.id, runId)).get();
					if (
						latest?.status !== "completed" ||
						latest.hash !== input.hash ||
						latest.revision !== run.revision
					)
						throw mismatch();
					for (const [hash, bytes] of data)
						tx.insert(artifacts)
							.values({ hash, bytes })
							.onConflictDoNothing()
							.run();
					tx.insert(selections)
						.values({ runId, layoutId, result })
						.onConflictDoNothing()
						.run();
				},
				{ behavior: "immediate" },
			),
		);
		return result;
	}
	return {
		start,
		get,
		select,
		active: (projectId: number) =>
			[...tasks].flatMap(([id, task]) =>
				task.projectId === projectId ? [`print-${id}`] : [],
			),
		list(revision: number) {
			return db.read
				.select({
					runId: runs.id,
					createdAt: runs.createdAt,
					status: runs.status,
				})
				.from(runs)
				.where(eq(runs.revision, revision))
				.orderBy(desc(runs.createdAt))
				.limit(50)
				.all();
		},
		async cancel(id: string) {
			const job = tasks.get(id);
			if (job) {
				job.controller.abort();
				await finish(id, { status: "cancelled" });
				await job.done;
			}
			return get(id);
		},
		async recover() {
			await db.write.execute((w) =>
				w
					.update(runs)
					.set({ status: "failed", error: "検査が中断されました" })
					.where(eq(runs.status, "running"))
					.run(),
			);
		},
		async close() {
			for (const t of tasks.values()) t.controller.abort();
			await Promise.all([...tasks.values()].map((t) => t.done));
		},
		file(revision: number, id: string, layout: string, fileId: string) {
			const record = db.read
				.select()
				.from(runs)
				.where(and(eq(runs.id, id), eq(runs.revision, revision)))
				.get();
			if (record?.status !== "completed") throw missing();
			const picked = db.read
				.select()
				.from(selections)
				.where(and(eq(selections.runId, id), eq(selections.layoutId, layout)))
				.get();
			const file = picked?.result.files.find((f) => f.id === fileId);
			if (!file) throw missing();
			const bytes = db.read
				.select()
				.from(artifacts)
				.where(eq(artifacts.hash, file.sha256))
				.get()?.bytes;
			if (!bytes || sha(bytes) !== file.sha256) throw mismatch();
			return { bytes, file };
		},
	};
}
