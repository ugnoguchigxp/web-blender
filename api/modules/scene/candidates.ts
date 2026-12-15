import { desc, eq, type SQL } from "drizzle-orm";
import type {
	Candidate,
	CandidateRequest,
	CandidateState,
} from "../../../shared/schemas/candidate";
import { zeroUnavailable } from "../../../shared/schemas/print";
import { proposalChange } from "../../../shared/schemas/scene";
import type { AppDatabaseClient } from "../../db";
import {
	candidateEvents,
	candidates,
	printRuns,
	modelingRequests as requests,
	revisions,
} from "../../db/schema";
import { sha } from "../print/formats";
import { completed } from "../print/runs";
import { candidateWork, recordActivity, type Track } from "./activity";
import { editingContext } from "./brief";
import type { CandidatePayload } from "./candidate-data";
import { namesById } from "./design";
import { StudioError } from "./document";
import { glbProbe, measureInterior } from "./probe";
import { storeProject } from "./projects";

export class Clarification extends StudioError {}

function printFailure(
	{ design, report, source, sourceHash }: CandidatePayload,
	glb: Buffer,
) {
	const settings = design.brief?.print;
	const print = report.print;
	if (!print) return settings ? "印刷条件を検査できませんでした" : undefined;
	if (
		!settings ||
		print.sourceHash !== sourceHash ||
		sha(source) !== sourceHash ||
		print.glbHash !== sha(glb)
	)
		return "印刷検査と原稿が一致しません";
	const { basis: _, ...options } = settings;
	if (requestSignature(options) !== requestSignature(print.options))
		return "印刷条件が変更されています";
	return (
		print.blockers[0] ??
		(settings.objective === "requireZero" ? zeroUnavailable : undefined)
	);
}

// Reconnecting clients may serialize records in a different key order. Array
// order (especially batch steps and vector coordinates) remains significant.
export function requestSignature(input: object) {
	return JSON.stringify(input, (_, value) =>
		value !== null && typeof value === "object" && !Array.isArray(value)
			? Object.fromEntries(
					Object.keys(value)
						.sort()
						.map((key) => [key, value[key]]),
				)
			: value,
	);
}
const fingerprint = (serialized: string) =>
	new Bun.CryptoHasher("sha256").update(serialized).digest("hex");

function matchesRequest(hash: string, raw: CandidateRequest) {
	// Keep accepting exact retries for requests written before key sorting.
	return (
		hash === fingerprint(requestSignature(raw)) ||
		hash === fingerprint(JSON.stringify(raw))
	);
}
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

// A previously persisted draft can predate today's geometry and ID checks.
// Validate it before branching or committing without rewriting its hash.
function validateStoredDesign(
	request: CandidateRequest,
	payload: CandidatePayload,
) {
	const parts = namesById(payload.design.partIds);
	if (
		parts.size === 0 &&
		("prompt" in request || proposalChange.safeParse(request.change).success)
	)
		throw new StudioError("名前の付いた部品が必要です");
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
			track: Track,
		) => Promise<PreparedCandidate>;
		notify: () => void;
		adopted: () => void;
	},
) {
	const previews = new Map<string, { attempt: number; png: Buffer }>();
	const jobs = new Map<
		string,
		{ controller: AbortController; task: Promise<void> }
	>();
	type Transaction = Parameters<
		Parameters<AppDatabaseClient["write"]["execute"]>[0]
	>[0];
	const record = (tx: Transaction, id: string) => {
		tx.insert(candidateEvents).values({ candidateId: id }).run();
		const row = tx
			.select({
				request: candidates.request,
				status: candidates.status,
				attempt: candidates.attempt,
				adopted: candidates.adoptedRevision,
				question: candidates.question,
			})
			.from(candidates)
			.where(eq(candidates.id, id))
			.get();
		if (!row) throw missing(id);
		const phase =
			row.status === "running"
				? "received"
				: row.status === "adopted"
					? "saved"
					: row.question
						? "question"
						: row.status;
		recordActivity(tx, candidateWork(row.request), {
			phase,
			attempt: row.attempt ?? undefined,
			revision: row.adopted ?? undefined,
		});
	};
	const find = () => db.read.select(summaries).from(candidates);
	function snapshot(parent: { id: string; hash: string }, base: number) {
		const row = db.read
			.select()
			.from(candidates)
			.where(eq(candidates.id, parent.id))
			.get();
		if (!row) throw missing(parent.id);
		const { payload, glb, png } = row;
		if (
			row.baseRevision !== base ||
			row.status !== "ready" ||
			!payload ||
			!glb ||
			!png ||
			row.hash !== parent.hash ||
			candidateHash(base, { payload, glb, png }) !== parent.hash
		)
			throw new StudioError("元の案の版・状態・ハッシュが一致しません", 409);
		validateStoredDesign(row.request, payload);
		return { payload, glb, png };
	}
	function get(id: string, includeSource = false): Candidate {
		const row = db.read
			.select({
				...summaries,
				hash: candidates.hash,
				question: candidates.question,
				attempt: candidates.attempt,
				payload: candidates.payload,
				request: candidates.request,
			})
			.from(candidates)
			.where(eq(candidates.id, id))
			.get();
		if (!row) throw missing(id);
		const { payload, request, question, attempt, ...summary } = row;
		const prepared =
			"requestId" in request && request.requestId
				? db.read
						.select()
						.from(requests)
						.where(eq(requests.id, request.requestId))
						.get()
				: undefined;
		const brief = payload?.design.brief ?? prepared?.brief;
		return {
			...summary,
			prompt: "prompt" in request ? request.prompt : prepared?.brief.prompt,
			requestId: prepared?.id,
			question: question ?? undefined,
			newProject:
				"prompt" in request
					? request.newProject
					: prepared?.brief.mode === "new",
			registered: !!prepared || ("prompt" in request && brief?.id === id),
			parent: "prompt" in request ? request.parent : prepared?.brief.parent,
			brief,
			project: payload?.project,
			glbHash: payload?.glbHash,
			review: payload?.review,
			attempts: payload?.attempts ?? attempt ?? undefined,
			context: payload
				? editingContext(payload.design, payload.source)
				: undefined,
			previous: payload?.previous,
			change: includeSource
				? (payload?.change ??
					("change" in request ? request.change : undefined))
				: undefined,
			source: includeSource
				? (payload?.design.recipe?.source ?? payload?.source)
				: undefined,
			cumulativeDifferences:
				payload?.cumulativeDifferences ?? payload?.design.differences ?? [],
			report: payload?.report ?? null,
			differences: payload?.design.differences ?? [],
			outsideScope: payload?.outsideScope ?? [],
		};
	}

	async function evaluate(request: CandidateRequest, signal: AbortSignal) {
		const id = request.id;
		let status: CandidateState = "failed";
		let error: string | null = null;
		let question: string | undefined;
		let prepared: PreparedCandidate | undefined;
		try {
			const work = candidateWork(request);
			const track: Track = async (step, png) => {
				signal.throwIfAborted();
				const recorded = await db.write.execute((writer) =>
					writer.transaction(
						(tx) => {
							const row = tx
								.select({ status: candidates.status })
								.from(candidates)
								.where(eq(candidates.id, id))
								.get();
							if (row?.status !== "running" || signal.aborted) return false;
							recordActivity(tx, work, step);
							return true;
						},
						{ behavior: "immediate" },
					),
				);
				if (!recorded) throw new StudioError("候補の処理は終了しました", 409);
				signal.throwIfAborted();
				if (png && step.attempt)
					previews.set(id, { attempt: step.attempt, png });
				hooks.notify();
			};
			prepared = await hooks.prepare(request, signal, track);
			signal.throwIfAborted();
			const blocked = printFailure(prepared.payload, prepared.glb);
			status =
				blocked ||
				prepared.payload.review?.passed === false ||
				prepared.payload.outsideScope.length ||
				prepared.payload.report.checks.some((r) => !r.passed)
					? "invalid"
					: "ready";
			if (status === "invalid")
				error = blocked
					? blocked
					: prepared.payload.review?.passed === false
						? prepared.payload.review.summary
						: prepared.payload.outsideScope.length
							? "変更を許可していない部品が変わりました"
							: "指定した実測条件が未達または計測不能です";
		} catch (e) {
			if (signal.aborted) return;
			if (e instanceof Clarification) question = e.message;
			else
				error =
					e instanceof StudioError ? e.message : "候補の評価に失敗しました";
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
							question,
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
	// Replay a transport retry before resolving the parent. The child remains
	// independently addressable even if its parent has since been discarded.
	function replay(raw: CandidateRequest) {
		const existing = db.read
			.select({ hash: candidates.requestHash })
			.from(candidates)
			.where(eq(candidates.id, raw.id))
			.get();
		if (!existing?.hash) return;
		if (!matchesRequest(existing.hash, raw))
			throw new StudioError("この候補 ID は別の依頼に使われています", 409);
		return get(raw.id);
	}
	async function start(
		request: CandidateRequest,
		selectedId: string | null,
		raw: CandidateRequest = request,
	) {
		const requestHash = fingerprint(requestSignature(raw));
		const created = await db.write.execute((writer) =>
			writer.transaction(
				(tx) => {
					const existing = tx
						.select({
							request: candidates.request,
							requestHash: candidates.requestHash,
						})
						.from(candidates)
						.where(eq(candidates.id, request.id))
						.get();
					if (existing) {
						if (
							existing.requestHash
								? !matchesRequest(existing.requestHash, raw)
								: requestSignature(existing.request) !==
									requestSignature(request)
						)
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
					let attempt: number | undefined;
					if ("requestId" in request && request.requestId) {
						const fixed = tx
							.select()
							.from(requests)
							.where(eq(requests.id, request.requestId))
							.get();
						if (!fixed || fixed.input.baseRevision !== latest)
							throw new StudioError("依頼と版が一致しません", 409);
						attempt = fixed.attempts + 1;
						if (fixed.attempts >= 3)
							throw new StudioError(
								"この依頼は3回試行しました。未達の理由と次の案を利用者に伝えてください",
								409,
							);
						if (fixed.lastId) {
							const last = tx
								.select({
									status: candidates.status,
									request: candidates.request,
								})
								.from(candidates)
								.where(eq(candidates.id, fixed.lastId))
								.get();
							if (last?.status === "running")
								throw new StudioError("前の試行を確認してください", 409);
							if (
								last &&
								"change" in last.request &&
								requestSignature(last.request.change) ===
									requestSignature(request.change) &&
								last.status === "invalid"
							)
								throw new StudioError(
									"未達の案と同じ操作です。実測を確認してください",
									409,
								);
						}
						tx.update(requests)
							.set({ attempts: attempt, lastId: request.id })
							.where(eq(requests.id, request.requestId))
							.run();
					}
					tx.insert(candidates)
						.values({
							id: request.id,
							baseRevision: request.baseRevision,
							selectedId,
							actor: request.actor,
							requestHash,
							attempt,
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
				.finally(() => {
					previews.delete(request.id);
					jobs.delete(request.id);
				});
			jobs.set(request.id, { controller, task });
			hooks.notify();
		}
		return get(request.id);
	}
	return {
		replay,
		snapshot,
		get,
		start,
		active: () =>
			Array.from(jobs).flatMap(([id, job]) =>
				job.controller.signal.aborted ? [] : [id],
			),
		preview(id: string, attempt: number) {
			const current = previews.get(id);
			if (!current || current.attempt !== attempt || !jobs.has(id))
				throw missing(id);
			return current.png;
		},
		list: (filter?: SQL) =>
			find()
				.where(filter)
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
			previews.delete(id);
			hooks.notify();
			return get(id);
		},
		async adopt(
			id: string,
			hash: string,
			chooseSelection: (design: CandidatePayload["design"]) => string | null,
		) {
			// Older previews estimated thickness from the bounding box. Measure
			// their pinned mesh before taking the write lock. The transaction
			// checks the same hash and state again in case an edit won the race.
			const preview = get(id);
			if (
				preview.status === "ready" &&
				preview.hash === hash &&
				preview.report?.checks.some(({ expected }) => expected.kind === "tray")
			) {
				const { glb, payload } = snapshot({ id, hash }, preview.baseRevision);
				const probe = await glbProbe(glb);
				const { checks, parts } = payload.report;
				for (const { expected } of checks) {
					if (expected.kind !== "tray") continue;
					const result = measureInterior(probe, expected, parts[expected.part]);
					if (!result.passed)
						throw new StudioError(
							"トレーの厚みが条件を満たしません。再評価してください",
							422,
							{ checks: [result] },
						);
				}
			}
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
						if (
							row.status !== "ready" ||
							!payload ||
							!glb ||
							!png ||
							printFailure(payload, glb) ||
							payload.outsideScope.length ||
							payload.report.checks.some((c) => !c.passed) ||
							payload.review?.passed === false
						)
							throw new StudioError("この候補は採用できません", 422, {
								id,
								status: row.status,
							});
						if (candidateHash(row.baseRevision, { payload, glb, png }) !== hash)
							throw new StudioError("候補の内容が一致しません", 409, { id });
						validateStoredDesign(row.request, payload);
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
								...storeProject(tx, revision, payload.project),
								actor: row.actor,
								label: row.label ?? "候補を採用",
								source,
								sourceHash,
								engine,
								report,
								glb,
								png,
								design: {
									...design,
									selectedId:
										"change" in row.request &&
										row.request.change.type === "openProject"
											? (design.selectedId ?? null)
											: chooseSelection(design),
								},
							})
							.run();
						if (report.print)
							tx.insert(printRuns)
								.values({
									id: report.print.runId,
									revision,
									signature: hash,
									createdAt: Date.now(),
									...completed(report.print),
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
