import { desc, eq } from "drizzle-orm";
import type {
	Candidate,
	CandidateRequest,
	CandidateState,
} from "../../../shared/schemas/candidate";
import type { AppDatabaseClient } from "../../db";
import { candidateEvents, candidates, revisions } from "../../db/schema";
import type { CandidatePayload } from "./candidate-data";
import { StudioError } from "./document";

const summaries = {
	id: candidates.id,
	baseRevision: candidates.baseRevision,
	selectedId: candidates.selectedId,
	actor: candidates.actor,
	status: candidates.status,
	createdAt: candidates.createdAt,
	label: candidates.label,
	error: candidates.error,
	adoptedRevision: candidates.adoptedRevision,
};

export type PreparedCandidate = {
	label: string;
	payload: CandidatePayload;
	glb: Buffer;
	png: Buffer;
};

function candidateHash(
	baseRevision: number,
	data: Pick<PreparedCandidate, "payload" | "glb" | "png">,
) {
	const hash = (bytes: Buffer) =>
		new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
	return new Bun.CryptoHasher("sha256")
		.update(
			JSON.stringify([
				baseRevision,
				data.payload,
				hash(data.glb),
				hash(data.png),
			]),
		)
		.digest("hex");
}

function missing(id: string) {
	return new StudioError("候補が見つかりません", 404, { id });
}
function conflict(revision: number) {
	return new StudioError(
		"元の版が変わりました。最新版で候補を評価してください",
		409,
		{ revision },
	);
}

export function candidateStore(
	db: AppDatabaseClient,
	hooks: {
		prepare: (
			request: CandidateRequest,
			signal: AbortSignal,
		) => Promise<PreparedCandidate>;
		notify: () => void;
		adopted: () => void;
	},
) {
	const jobs = new Map<
		string,
		{ controller: AbortController; task: Promise<void> }
	>();
	type Transaction = Parameters<
		Parameters<AppDatabaseClient["write"]["execute"]>[0]
	>[0];
	const record = (tx: Pick<Transaction, "insert">, id: string) =>
		tx.insert(candidateEvents).values({ candidateId: id }).run();
	const find = () => db.read.select(summaries).from(candidates);
	function get(id: string): Candidate {
		const row = db.read
			.select({
				...summaries,
				hash: candidates.hash,
				payload: candidates.payload,
				request: candidates.request,
			})
			.from(candidates)
			.where(eq(candidates.id, id))
			.get();
		if (!row) throw missing(id);
		const { payload, request, ...summary } = row;
		return {
			...summary,
			prompt: "prompt" in request ? request.prompt : undefined,
			report: payload?.report ?? null,
			differences: payload?.design.differences ?? [],
			outsideScope: payload?.outsideScope ?? [],
		};
	}

	async function evaluate(request: CandidateRequest, signal: AbortSignal) {
		const id = request.id;
		let status: CandidateState = "failed";
		let error: string | null = null;
		let prepared: PreparedCandidate | undefined;
		try {
			prepared = await hooks.prepare(request, signal);
			signal.throwIfAborted();
			status =
				prepared.payload.outsideScope.length ||
				prepared.payload.report.checks.some((r) => !r.passed)
					? "invalid"
					: "ready";
			if (status === "invalid") error = "条件に合わない変更があります";
		} catch (e) {
			if (signal.aborted) return;
			error = e instanceof StudioError ? e.message : "候補の評価に失敗しました";
		}
		await db.write.execute((writer) =>
			writer.transaction(
				(tx) => {
					const row = tx
						.select({ status: candidates.status })
						.from(candidates)
						.where(eq(candidates.id, id))
						.get();
					if (row?.status !== "running") return;
					tx.update(candidates)
						.set({
							status,
							error,
							label: prepared?.label,
							hash: prepared
								? candidateHash(request.baseRevision, prepared)
								: null,
							payload: prepared?.payload,
							glb: prepared?.glb,
							png: prepared?.png,
						})
						.where(eq(candidates.id, id))
						.run();
					record(tx, id);
				},
				{ behavior: "immediate" },
			),
		);
		hooks.notify();
	}
	async function start(request: CandidateRequest, selectedId: string | null) {
		const created = await db.write.execute((writer) =>
			writer.transaction(
				(tx) => {
					const existing = tx
						.select({ request: candidates.request })
						.from(candidates)
						.where(eq(candidates.id, request.id))
						.get();
					if (existing) {
						if (JSON.stringify(existing.request) !== JSON.stringify(request))
							throw new StudioError(
								"この候補 ID は別の依頼に使われています",
								409,
								{ id: request.id },
							);
						return false;
					}
					const latest =
						tx
							.select({ revision: revisions.revision })
							.from(revisions)
							.orderBy(desc(revisions.revision))
							.limit(1)
							.get()?.revision ?? 0;
					if (latest !== request.baseRevision) throw conflict(latest);
					tx.insert(candidates)
						.values({
							id: request.id,
							baseRevision: request.baseRevision,
							selectedId,
							actor: request.actor,
							request,
							status: "running",
							label:
								"prompt" in request ? request.prompt.slice(0, 80) : undefined,
						})
						.run();
					record(tx, request.id);
					return true;
				},
				{ behavior: "immediate" },
			),
		);
		if (created) {
			const controller = new AbortController();
			const task = evaluate(request, controller.signal)
				.catch((e) => console.error(e))
				.finally(() => jobs.delete(request.id));
			jobs.set(request.id, { controller, task });
			hooks.notify();
		}
		return get(request.id);
	}
	return {
		get,
		start,
		list: () =>
			find()
				.orderBy(desc(candidates.createdAt), desc(candidates.id))
				.limit(30)
				.all(),
		version: () =>
			db.read
				.select({ seq: candidateEvents.seq })
				.from(candidateEvents)
				.orderBy(desc(candidateEvents.seq))
				.limit(1)
				.get()?.seq ?? 0,
		request(id: string) {
			const row = db.read
				.select({
					request: candidates.request,
					status: candidates.status,
					selectedId: candidates.selectedId,
				})
				.from(candidates)
				.where(eq(candidates.id, id))
				.get();
			if (!row) throw missing(id);
			return row;
		},
		file(id: string, kind: "png" | "glb") {
			const data = db.read
				.select({ data: candidates[kind] })
				.from(candidates)
				.where(eq(candidates.id, id))
				.get()?.data;
			if (!data) throw missing(id);
			return Buffer.from(data);
		},
		async end(id: string, status: "cancelled" | "discarded") {
			await db.write.execute((writer) =>
				writer.transaction(
					(tx) => {
						const row = tx
							.select({ status: candidates.status })
							.from(candidates)
							.where(eq(candidates.id, id))
							.get();
						if (!row) throw missing(id);
						if (row.status === status) return;
						const allowed =
							status === "cancelled"
								? row.status === "running"
								: ["ready", "invalid", "failed"].includes(row.status);
						if (!allowed)
							throw new StudioError("この候補の操作は完了済みです", 409, {
								id,
								status: row.status,
							});
						tx.update(candidates)
							.set({
								status,
								error: null,
								hash: null,
								payload: null,
								glb: null,
								png: null,
							})
							.where(eq(candidates.id, id))
							.run();
						record(tx, id);
					},
					{ behavior: "immediate" },
				),
			);
			jobs.get(id)?.controller.abort();
			hooks.notify();
			return get(id);
		},
		async adopt(
			id: string,
			hash: string,
			chooseSelection: (design: CandidatePayload["design"]) => string | null,
		) {
			const result = await db.write.execute((writer) =>
				writer.transaction(
					(tx) => {
						const row = tx
							.select()
							.from(candidates)
							.where(eq(candidates.id, id))
							.get();
						if (!row) throw missing(id);
						if (row.hash !== hash)
							throw new StudioError("表示された候補と一致しません", 409, {
								id,
							});
						if (row.status === "adopted" && row.adoptedRevision)
							return { revision: row.adoptedRevision, committed: false };
						const { payload, glb, png } = row;
						if (row.status !== "ready" || !payload || !glb || !png)
							throw new StudioError("この候補は採用できません", 422, {
								id,
								status: row.status,
							});
						if (candidateHash(row.baseRevision, { payload, glb, png }) !== hash)
							throw new StudioError("候補の内容が一致しません", 409, { id });
						const latest =
							tx
								.select({ revision: revisions.revision })
								.from(revisions)
								.orderBy(desc(revisions.revision))
								.limit(1)
								.get()?.revision ?? 0;
						if (latest !== row.baseRevision) throw conflict(latest);
						const revision = latest + 1;
						const { source, sourceHash, engine, report, design } = payload;
						tx.insert(revisions)
							.values({
								revision,
								actor: row.actor,
								label: row.label ?? "候補を採用",
								source,
								sourceHash,
								engine,
								report,
								glb,
								png,
								design: { ...design, selectedId: chooseSelection(design) },
							})
							.run();
						tx.update(candidates)
							.set({ status: "adopted", adoptedRevision: revision })
							.where(eq(candidates.id, id))
							.run();
						record(tx, id);
						return { revision, committed: true };
					},
					{ behavior: "immediate" },
				),
			);
			if (result.committed) hooks.adopted();
			return result.revision;
		},
		async recover() {
			await db.write.execute((writer) =>
				writer.transaction(
					(tx) => {
						const pending = tx
							.select({ id: candidates.id })
							.from(candidates)
							.where(eq(candidates.status, "running"))
							.all();
						for (const { id } of pending) {
							tx.update(candidates)
								.set({ status: "failed", error: "サーバーが再起動しました" })
								.where(eq(candidates.id, id))
								.run();
							record(tx, id);
						}
					},
					{ behavior: "immediate" },
				),
			);
		},
		async close() {
			for (const { controller } of jobs.values()) controller.abort();
			await Promise.all([...jobs.values()].map((job) => job.task));
		},
	};
}
