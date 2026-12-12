import { desc, eq } from "drizzle-orm";
import type {
	AssistantRequest,
	Proposal,
} from "../../../shared/schemas/candidate";
import type { Edit, Scene, Signal } from "../../../shared/schemas/scene";
import { type AppDatabaseClient, schema } from "../../db";
import { type Assistant, suggestion } from "./assistant";
import { candidateStore } from "./candidates";
import {
	compareParts,
	type Design,
	emptyDesign,
	mapChecks,
	nameFor,
	partIds,
	remapNames,
	resolvePart,
} from "./design";
import { emptySource, modify, parameters, StudioError } from "./document";
import { evaluate, requireChecks } from "./engine";
import type { EngineProcesses } from "./engine-process";
import { meshes } from "./mesh";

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
	design: r.design,
};
type Revision = Pick<typeof r.$inferSelect, keyof typeof columns>;
type Evaluated = Awaited<ReturnType<typeof evaluate>>;

function navigation(row: Revision) {
	return (
		row.design.navigation ?? {
			undo: row.revision > 1 ? row.revision - 1 : null,
			redo: [],
		}
	);
}

function plan(row: Revision, change: Edit["change"], target?: Revision) {
	const starting = target ?? row;
	const recipe = starting.design.recipe ?? {
		source: starting.source,
		steps: [],
	};
	const design: Design & { recipe: NonNullable<Design["recipe"]> } = {
		...starting.design,
		recipe: { ...recipe, steps: [...recipe.steps] },
		navigation: { undo: row.revision, redo: [] },
	};
	const part = (ref: string) => resolvePart(row.design.partIds, ref);
	let renames = new Map<string, string>();
	let label: string | undefined;
	let focus: string | undefined;
	switch (change.type) {
		case "undo":
		case "redo":
			if (!target) throw new StudioError("移動できる版がありません", 409);
			design.navigation =
				change.type === "undo"
					? {
							undo: navigation(target).undo,
							redo: [row.revision, ...navigation(row).redo],
						}
					: { undo: row.revision, redo: navigation(row).redo.slice(1) };
			label = change.type === "undo" ? "元に戻す" : "やり直す";
			break;
		case "new":
			Object.assign(design, emptyDesign, {
				recipe: { source: emptySource, steps: [] },
			});
			label = "空のシーンを作成";
			break;
		case "restore":
			label = `r${change.revision} を復元`;
			break;
		case "replace": {
			label = "スクリプトを更新";
			design.recipe = { source: change.source, steps: [] };
			const mapping = remapNames(row.design.partIds, change.renames ?? {});
			design.partIds = mapping.partIds;
			renames = mapping.renames;
			break;
		}
		case "params": {
			const changed = modify(recipe.source, row.report.parts, change);
			design.recipe.source = changed.source;
			label = changed.label;
			break;
		}
		case "constraints":
			design.constraints = mapChecks(change.checks, (ref) => {
				const name = part(ref);
				return design.partIds[name] ?? ref;
			});
			label = "継続する検査条件を更新";
			break;
		case "pivot": {
			focus = part(change.part);
			const id = design.partIds[focus];
			if (!id) throw new StudioError("回転支点の部品が見つかりません");
			design.pivots = { ...design.pivots, [id]: change.pivot };
			label = `${focus} の回転支点を変更`;
			break;
		}
		case "add":
			design.recipe.steps.push(change);
			break;
		case "reorder": {
			const { from, to } = change;
			const steps = design.recipe.steps;
			const step = steps[from];
			if (!step || !steps[to])
				throw new StudioError("加工の順番を確認してください", 400);
			if (
				![
					"bevel",
					"shell",
					"array",
					"mirror",
					"extrude",
					"inset",
					"align",
					"rotate",
					"translate",
					"scale",
					"color",
				].includes(step.type)
			)
				throw new StudioError("この操作は並べ替えできません");
			steps.splice(from, 1);
			steps.splice(to, 0, step);
			label = "加工の順番を変更";
			break;
		}
		default: {
			const name = part(change.part);
			const step = { ...change, part: name };
			if (step.type === "rotate") {
				const id = design.partIds[name];
				step.pivot ??= id ? (design.pivots[id] ?? "center") : "center";
			}
			if (step.type === "rename") {
				const mapping = remapNames(design.partIds, { [name]: step.name });
				design.partIds = mapping.partIds;
				renames = mapping.renames;
			}
			if (step.type === "boolean") step.tool = part(step.tool);
			design.recipe.steps.push(step);
		}
	}
	return { design, renames, label, focus };
}

export async function studio(
	db: AppDatabaseClient,
	initialSource: string,
	assistant?: Assistant,
	processes?: EngineProcesses,
) {
	const identity = db.read.select().from(schema.identity).get();
	if (!identity) throw new StudioError("シーン ID がありません", 503);
	const { sceneId } = identity;
	const findHead = () =>
		db.read.select(columns).from(r).orderBy(desc(r.revision)).limit(1).get();
	function head() {
		const row = findHead();
		if (!row) throw new StudioError("シーンの初期化に失敗しました", 503);
		return row;
	}
	function revision(number: number) {
		const row = db.read
			.select(columns)
			.from(r)
			.where(eq(r.revision, number))
			.get();
		if (!row) throw new StudioError("版が見つかりません", 404);
		return row;
	}
	function file(revision: number, format: "glb" | "png") {
		const bytes = db.read
			.select({ bytes: r[format] })
			.from(r)
			.where(eq(r.revision, revision))
			.get()?.bytes;
		if (!bytes) throw new StudioError("版が見つかりません", 404);
		return Buffer.from(bytes);
	}

	const listeners = new Set<(s: Signal) => void>();
	let selectedId: string | null = null;
	let busy: string | null = null;
	let selectionVersion = 0;
	const signal = (): Signal => {
		const row = head();
		return {
			sceneId,
			revision: row.revision,
			selected: selectedId
				? (nameFor(row.design.partIds, selectedId) ?? null)
				: null,
			busy,
			candidateVersion: candidates.version(),
		};
	};
	const notify = (error?: string) => {
		const s = { ...signal(), error };
		for (const fn of listeners) {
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

	async function commit(
		base: number,
		actor: string,
		label: string,
		design: Design,
		evaluated: Evaluated,
	) {
		const { source, sourceHash, engine, report, glb, png } = evaluated;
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
						.values({
							revision: base + 1,
							actor,
							label,
							design,
							source,
							sourceHash,
							engine,
							report,
							glb,
							png,
						})
						.run();
				},
				{ behavior: "immediate" },
			),
		);
	}
	if (!findHead()) {
		const evaluated = await evaluate(initialSource, [], { processes });
		const ids = partIds({}, Object.keys(evaluated.report.parts), 1);
		await commit(
			0,
			"studio",
			"シーンを作成",
			{ ...emptyDesign, partIds: ids },
			evaluated,
		);
	}
	const first = head();
	selectedId =
		first.design.selectedId === undefined
			? (Object.values(first.design.partIds)[0] ?? null)
			: first.design.selectedId;

	function describeRevision(current: Revision) {
		const { design, ...row } = current;
		return {
			...row,
			sceneId,
			partIds: design.partIds,
			constraints: design.constraints,
			pivots: design.pivots,
			differences: design.differences,
			steps: design.recipe?.steps ?? [],
			undoRevision: navigation(current).undo,
			redoRevision: navigation(current).redo[0] ?? null,
			params: parameters(design.recipe?.source ?? row.source),
		};
	}
	function read(): Scene {
		const current = head();
		const { design } = current;
		return {
			...describeRevision(current),
			selected: selectedId
				? (nameFor(design.partIds, selectedId) ?? null)
				: null,
			history: db.read
				.select(meta)
				.from(r)
				.orderBy(desc(r.revision))
				.limit(30)
				.all(),
		};
	}

	async function prepare(row: Revision, edit: Edit, signal?: AbortSignal) {
		const { change, expectations, scope } = edit;
		const target =
			change.type === "restore"
				? change.revision
				: change.type === "undo"
					? navigation(row).undo
					: change.type === "redo"
						? navigation(row).redo[0]
						: undefined;
		const next = plan(row, change, target ? revision(target) : undefined);
		const { design, renames } = next;
		const allowed =
			scope &&
			new Set(
				scope.map(
					(ref) => row.design.partIds[resolvePart(row.design.partIds, ref)],
				),
			);
		const expected = mapChecks(
			[...design.constraints, ...expectations],
			(ref) => {
				const old = nameFor(row.design.partIds, ref);
				return nameFor(design.partIds, ref) ?? (old && renames.get(old)) ?? ref;
			},
		);
		const evaluated = await evaluate(design.recipe.source, expected, {
			processes,
			steps: design.recipe.steps,
			enforceChecks: false,
			allowEmpty: design.recipe.source === emptySource,
			signal,
		});
		const names = Object.keys(evaluated.report.parts);
		for (const [old, name] of renames) {
			if (!names.includes(name) || names.includes(old))
				throw new StudioError("改名後の部品の対応を確認できません", 422, {
					previousName: old,
					name,
				});
		}
		design.partIds = partIds(design.partIds, names, row.revision + 1);
		design.pivots = Object.fromEntries(
			Object.values(design.partIds).flatMap((id) => {
				const pivot = design.pivots[id];
				return pivot ? [[id, pivot]] : [];
			}),
		);
		design.differences = compareParts(
			{
				ids: row.design.partIds,
				parts: row.report.parts,
				pivots: row.design.pivots,
				meshes: Object.keys(row.report.parts).length
					? meshes(file(row.revision, "glb"))
					: new Map(),
			},
			{
				ids: design.partIds,
				parts: evaluated.report.parts,
				pivots: design.pivots,
				meshes: evaluated.partMeshes,
			},
		);
		const outsideScope = allowed
			? design.differences.filter((diff) => !allowed.has(diff.id))
			: [];
		return {
			design,
			evaluated,
			outsideScope,
			label: next.label ?? evaluated.label ?? "形状を更新",
			focus: next.focus ?? (next.label ? undefined : evaluated.focus),
		};
	}
	const candidates = candidateStore(db, {
		async prepare(request, signal) {
			const row = revision(request.baseRevision);
			const result =
				"prompt" in request
					? await prepareAssistant(row, request, signal)
					: await prepare(row, request, signal);
			const { design, evaluated, outsideScope, label } = result;
			const { source, sourceHash, engine, report, glb, png } = evaluated;
			return {
				label,
				payload: { source, sourceHash, engine, report, design, outsideScope },
				glb,
				png,
			};
		},
		notify,
		adopted() {
			selectedId = head().design.selectedId ?? null;
			notify();
		},
	});

	async function prepareAssistant(
		row: Revision,
		request: AssistantRequest,
		signal: AbortSignal,
	) {
		if (!assistant) throw new StudioError("LLM が設定されていません", 503);
		let feedback: unknown;
		for (let attempt = 0; attempt < 3; attempt++) {
			signal.throwIfAborted();
			try {
				const suggested = suggestion.parse(
					await assistant.suggest(
						{
							request,
							scene: {
								revision: row.revision,
								source: row.source,
								partIds: row.design.partIds,
								constraints: row.design.constraints,
								pivots: row.design.pivots,
								params: parameters(row.design.recipe?.source ?? row.source),
								parts: row.report.parts,
								contacts: row.report.contacts,
								sections: row.report.sections,
							},
							feedback,
						},
						signal,
					),
				);
				const { change, expectations } = suggested;
				if (
					["constraints", "restore", "new", "undo", "redo"].includes(
						change.type,
					)
				)
					throw new StudioError("制約の更新と履歴の復元は利用者が行います");
				const next = await prepare(
					row,
					{
						baseRevision: row.revision,
						actor: "web",
						change,
						expectations,
						scope:
							request.selectedOnly && request.selectedId
								? [request.selectedId]
								: undefined,
					},
					signal,
				);
				const failed = next.evaluated.report.checks.filter(
					(check) => !check.passed,
				);
				if ((!failed.length && !next.outsideScope.length) || attempt === 2)
					return next;
				feedback = { failed, outsideScope: next.outsideScope };
			} catch (e) {
				if (
					signal.aborted ||
					attempt === 2 ||
					(e instanceof StudioError && e.status === 503)
				)
					throw e;
				feedback = {
					error: e instanceof Error ? e.message : "入力を評価できません",
				};
			}
		}
		throw new StudioError("有効な候補を作成できません");
	}

	function ask(request: AssistantRequest) {
		if (!assistant) throw new StudioError("LLM が設定されていません", 503);
		const base = revision(request.baseRevision);
		const selected =
			request.selectedId &&
			base.design.partIds[resolvePart(base.design.partIds, request.selectedId)];
		if (request.selectedOnly && !selected)
			throw new StudioError("対象の部品を選択してください", 400);
		return candidates.start(
			{ ...request, selectedId: selected || null },
			selected || null,
		);
	}

	function propose(request: Proposal, basedOn = selectedId) {
		const base = revision(request.baseRevision);
		if (request.selectedId !== undefined) {
			if (
				request.selectedId !== null &&
				!Object.values(base.design.partIds).includes(request.selectedId)
			)
				throw new StudioError("選択した部品が元の版にありません", 409);
			basedOn = request.selectedId;
		}
		const ref = (name: string) => {
			const resolved = nameFor(base.design.partIds, name);
			return resolved ? (base.design.partIds[resolved] ?? name) : name;
		};
		const scope = request.scope?.map(ref);
		if (
			request.selectedId &&
			scope &&
			(scope.length !== 1 || scope[0] !== request.selectedId)
		)
			throw new StudioError("変更範囲が選択した部品と一致しません", 409);
		const change =
			request.change.type === "boolean"
				? { ...request.change, tool: ref(request.change.tool) }
				: request.change;
		if ("part" in change) resolvePart(base.design.partIds, change.part);
		return candidates.start(
			{
				...request,
				change:
					"part" in change ? { ...change, part: ref(change.part) } : change,
				scope: request.selectedId ? [request.selectedId] : scope,
				expectations: mapChecks(request.expectations, ref),
			},
			basedOn,
		);
	}

	return {
		sceneId,
		read,
		saved(number: number) {
			const row = revision(number);
			const glbHash = new Bun.CryptoHasher("sha256")
				.update(file(number, "glb"))
				.digest("hex");
			return { ...describeRevision(row), glbHash };
		},
		candidates,
		assistantModel: assistant?.model ?? null,
		ask,
		propose,
		rebase(id: string, newId: string, baseRevision: number) {
			const previous = candidates.request(id);
			if (!["ready", "failed", "invalid"].includes(previous.status))
				throw new StudioError("この候補は再評価できません", 409, { id });
			return "prompt" in previous.request
				? ask({
						...previous.request,
						id: newId,
						baseRevision,
						image: undefined,
					})
				: propose(
						{ ...previous.request, id: newId, baseRevision },
						previous.selectedId,
					);
		},
		async adopt(id: string, hash: string) {
			const revision = await candidates.adopt(id, hash, (design) =>
				selectedId === null || nameFor(design.partIds, selectedId)
					? selectedId
					: (Object.values(design.partIds)[0] ?? null),
			);
			return { revision, scene: read() };
		},
		subscribe(fn: (s: Signal) => void) {
			fn(signal());
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
			};
		},
		select(base: number, part: string | null) {
			const row = current(base);
			selectedId =
				part === null
					? null
					: (row.design.partIds[resolvePart(row.design.partIds, part)] ?? null);
			selectionVersion++;
			return notify();
		},
		file,
		async edit(edit: Edit) {
			const row = current(edit.baseRevision);
			if (busy) throw new StudioError("別の編集を評価中です", 409);
			const before = selectionVersion;
			busy = edit.actor;
			let error: string | undefined;
			try {
				notify();
				const { design, evaluated, outsideScope, label, focus } = await prepare(
					row,
					edit,
				);
				if (outsideScope.length)
					throw new StudioError("指定範囲の外にも変更があります", 422, {
						outsideScope,
						checks: evaluated.report.checks,
					});
				requireChecks(evaluated.report);
				const resolvedFocus =
					focus && Object.hasOwn(design.partIds, focus)
						? design.partIds[focus]
						: undefined;
				const previous =
					before === selectionVersion
						? (resolvedFocus ?? selectedId)
						: selectedId;
				design.selectedId =
					previous === null || Object.values(design.partIds).includes(previous)
						? previous
						: (Object.values(design.partIds)[0] ?? null);
				await commit(row.revision, edit.actor, label, design, evaluated);
				selectedId =
					selectionVersion === before ? design.selectedId : selectedId;
				if (selectedId && !nameFor(design.partIds, selectedId))
					selectedId = design.selectedId;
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
