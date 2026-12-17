import { desc, eq } from "drizzle-orm";
import type {
	ActivityFeed,
	ProgressReport,
} from "../../../shared/schemas/activity";
import type {
	AssistantRequest,
	Brief,
	ModelingRequest,
	Proposal,
	Review,
} from "../../../shared/schemas/candidate";
import {
	compareScore,
	type PrintReport,
	printOptions,
	printScore,
	printSummary,
} from "../../../shared/schemas/print";
import {
	type Edit,
	proposalChange,
	type Scene,
	type Signal,
} from "../../../shared/schemas/scene";
import { type AppDatabaseClient, schema } from "../../db";
import { checkPrint } from "../print/check";
import { printStore } from "../print/runs";
import {
	activityLog,
	cliWork,
	measured,
	operation,
	recordActivity,
	requestWork,
	type Track,
	type Work,
} from "./activity";
import { animatedEngine, animatedSnapshot } from "./animated";
import { type Assistant, suggestion } from "./assistant";
import { bindBrief, buildBrief, editingContext } from "./brief";
import { Clarification, candidateStore, requestSignature } from "./candidates";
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
import { evaluate, exportModel, requireChecks } from "./engine";
import type { EngineProcesses } from "./engine-process";
import { meshes } from "./mesh";
import { projectLibrary, storeProject } from "./projects";
import { textureAssets } from "./texture-assets";
import { textureGlb } from "./texture-glb";

const r = schema.revisions;
const meta = {
	revision: r.revision,
	projectId: r.projectId,
	projectTitle: r.projectTitle,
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
type WorkingRow = Revision & {
	draft?: {
		project?: { id: number; title: string };
		glb: Buffer;
		png: Buffer;
		previous?: ReturnType<typeof editingContext>;
	};
};
type Evaluated = Awaited<ReturnType<typeof evaluate>>;

function navigation(row: Revision) {
	return (
		row.design.navigation ?? {
			undo: row.revision > 1 ? row.revision - 1 : null,
			redo: [],
		}
	);
}

function plan(
	row: WorkingRow,
	change: Edit["change"],
	target?: Revision,
): {
	design: Design & { recipe: NonNullable<Design["recipe"]> };
	renames: Map<string, string>;
	label?: string;
	focus?: string;
} {
	if (change.type === "batch") {
		let stage = row;
		const renames = new Map<string, string>();
		for (const [index, operation] of change.changes.entries()) {
			if (operation.type === "replace" && index !== 0)
				throw new StudioError("原稿の置換は最初の操作だけに指定できます");
			const next = plan(stage, operation);
			for (const [a, b] of next.renames) renames.set(a, b);
			if (
				operation.type === "add" &&
				operation.name &&
				!Object.hasOwn(next.design.partIds, operation.name)
			)
				next.design.partIds = {
					...next.design.partIds,
					...partIds(next.design.partIds, [operation.name], row.revision + 1),
				};
			stage = { ...stage, design: next.design };
		}
		return {
			design: {
				...stage.design,
				recipe: stage.design.recipe ?? { source: stage.source, steps: [] },
			},
			renames,
			label: `${change.changes.length} 件の操作`,
		};
	}
	const starting = target ?? row;
	const recipe = starting.design.recipe ?? {
		source: starting.source,
		steps: [],
	};
	const design: Design & { recipe: NonNullable<Design["recipe"]> } = {
		...starting.design,
		recipe: { ...recipe, steps: [...recipe.steps] },
		navigation: row.draft ? navigation(row) : { undo: row.revision, redo: [] },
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
		case "openProject":
			if (!target) throw new StudioError("作品が見つかりません", 404);
			design.navigation = navigation(target);
			label = "作品を開く";
			break;
		case "createProject":
		case "new":
			Object.assign(design, emptyDesign, {
				brief: undefined,
				textures: undefined,
				navigation: { undo: null, redo: [] },
				selectedId: null,
				recipe: {
					source: change.type === "new" ? emptySource : change.source,
					steps: [],
				},
			});
			label = change.type === "new" ? "空のシーンを作成" : change.title;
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
		case "texture": {
			const changed = new Set<string>();
			const textures = { ...design.textures };
			for (const binding of change.bindings) {
				const name = part(binding.part);
				const id = design.partIds[name];
				if (!id || changed.has(id))
					throw new StudioError("部品ごとに1つの質感を指定してください");
				changed.add(id);
				if (binding.texture) textures[id] = binding.texture;
				else delete textures[id];
				if (change.bindings.length === 1) focus = name;
			}
			design.textures = textures;
			label = `${focus ?? `${changed.size}部品`}のテクスチャーを更新`;
			break;
		}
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
		case "updateStep": {
			const before = recipe.steps[change.index];
			const step = { ...change.step };
			if (
				step.type === "add" &&
				before?.type === "add" &&
				(step.name === undefined || step.name === before.name) &&
				step.shape === before.shape
			) {
				step.name ??= before.name;
				step.sizeMm ??= before.sizeMm;
				step.atMm ??= before.atMm;
				design.recipe.steps[change.index] = step;
				label = "作成時の寸法と位置を更新";
				break;
			}
			if (
				!before ||
				before.type !== step.type ||
				!("part" in step) ||
				!("part" in before) ||
				["rename", "remove"].includes(step.type)
			)
				throw new StudioError("同じ種類の加工手順を指定してください");
			// The engine replays the historical name, while an editor may refer to
			// the part by its current name or stable ID after subsequent renames.
			const samePart = (ref: string, original: string) => {
				if (ref === original) return true;
				let current = original;
				for (const later of recipe.steps.slice(change.index + 1)) {
					if (later.type === "rename" && later.part === current)
						current = later.name;
				}
				return part(ref) === current;
			};
			if (!samePart(step.part, before.part))
				throw new StudioError("加工する部品は変更できません");
			step.part = before.part;
			if (step.type === "rotate" && before.type === "rotate")
				step.pivot ??= before.pivot;
			if (step.type === "boolean" && before.type === "boolean") {
				if (!samePart(step.tool, before.tool))
					throw new StudioError("加工用の部品は変更できません");
				step.tool = before.tool;
				step.keepTool ??= before.keepTool;
			}
			design.recipe.steps[change.index] = step;
			label = "加工手順を更新";
			break;
		}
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
	const library = projectLibrary(db);
	const assets = textureAssets(db);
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

	const activity = activityLog(db);
	const listeners = new Set<(s: Signal) => void>();
	let selectedId: string | null = null;
	let busy: string | null = null;
	let selectionVersion = 0;
	const signal = (): Signal => {
		const row = head();
		return {
			selectedId,
			sceneId,
			revision: row.revision,
			selected: selectedId
				? (nameFor(row.design.partIds, selectedId) ?? null)
				: null,
			busy,
			candidateVersion: candidates.version(),
			activityVersion: activity.version(),
			libraryVersion: library.version(),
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
		project?: { id: number; title: string },
		work?: Work,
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
							...storeProject(tx, base + 1, project),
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
					if (work)
						recordActivity(tx, work, {
							phase: "saved",
							revision: base + 1,
							parts: Object.keys(report.parts).length,
						});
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
			brief: design.brief,
			partIds: design.partIds,
			textures: design.textures,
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
		const project = library.current(current.projectId, current.report);
		return {
			...describeRevision(current),
			project,
			projectTitle: project.title,
			selected: selectedId
				? (nameFor(design.partIds, selectedId) ?? null)
				: null,
			history: db.read
				.select(meta)
				.from(r)
				.where(eq(r.projectId, current.projectId))
				.orderBy(desc(r.revision))
				.limit(30)
				.all(),
		};
	}

	async function prepare(
		row: WorkingRow,
		edit: Edit,
		track?: Track,
		candidate?: { signal: AbortSignal; brief?: Brief },
	) {
		const { signal, brief } = candidate ?? {};
		const { change, expectations, scope } = edit;
		const target =
			change.type === "restore" || change.type === "openProject"
				? change.revision
				: change.type === "undo"
					? navigation(row).undo
					: change.type === "redo"
						? navigation(row).redo[0]
						: undefined;
		const prior = target ? revision(target) : undefined;
		const fresh = change.type === "createProject" || change.type === "new";
		const switching = change.type === "openProject";
		if ((fresh || switching) && scope)
			throw new StudioError("作品の切替に部品範囲は指定できません", 409);
		if (switching) {
			const project = library.get(change.projectId);
			if (
				!prior ||
				prior.projectId !== project.id ||
				project.latest !== prior.revision ||
				prior.projectId === row.projectId
			)
				throw new StudioError("作品の最新版を選択してください", 409);
		} else if (prior && prior.projectId !== row.projectId)
			throw new StudioError("別の作品の版は復元できません", 409);
		if (row.engine === animatedEngine && !prior && !fresh)
			throw new StudioError(
				"GLB 版は表示・再生用です。編集するには履歴から Forma 版を復元してください",
				409,
			);
		if (prior?.engine === animatedEngine && (expectations.length || scope))
			throw new StudioError("GLB 版への復元には加工条件を指定できません", 409);
		const owner = library.get(prior?.projectId ?? row.projectId);
		const project = fresh
			? {
					id: row.revision + 1,
					title:
						change.type === "createProject"
							? change.title
							: `作品 ${row.revision + 1}`,
				}
			: (row.draft?.project ?? { id: owner.id, title: owner.title });
		if (brief) {
			if (
				!proposalChange.safeParse(change).success ||
				(brief.mode === "new") !== (change.type === "createProject")
			)
				throw new StudioError("依頼と操作の対象が一致しません", 409);
			const first = change.type === "batch" ? change.changes[0] : change;
			if (first?.type === "replace" && row.design.recipe?.steps.length)
				throw new StudioError(
					"加工手順が失われます。寸法か加工手順を変更するか、別作品にしてください",
				);
		}
		await track?.(operation(change));
		const next = plan(row, change, prior);
		const { design, renames } = next;
		if (brief) design.brief = brief;
		const allowed =
			scope &&
			new Set(
				scope.map(
					(ref) => row.design.partIds[resolvePart(row.design.partIds, ref)],
				),
			);
		const expected = mapChecks(
			[
				...design.constraints,
				...(design.brief?.requirements.map((r) => r.check) ?? []),
				...expectations,
			],
			(ref) => {
				const old =
					fresh || switching ? undefined : nameFor(row.design.partIds, ref);
				return nameFor(design.partIds, ref) ?? (old && renames.get(old)) ?? ref;
			},
		);
		// Opening an existing project is a navigation operation. Preserve even
		// one-time measurements and exports from the originally evaluated version.
		if (
			prior &&
			!expectations.length &&
			!scope &&
			(switching ||
				prior.engine === animatedEngine ||
				row.engine === animatedEngine)
		) {
			const glb = file(prior.revision, "glb");
			const evaluated: Evaluated = {
				source: prior.source,
				sourceHash: prior.sourceHash,
				engine: prior.engine,
				report: prior.report.print
					? { ...prior.report, print: undefined }
					: prior.report,
				glb,
				png: file(prior.revision, "png"),
				partMeshes: Object.keys(prior.report.parts).length
					? meshes(glb)
					: new Map(),
				label: undefined,
				focus: undefined,
			};
			if (
				candidate &&
				design.brief?.print &&
				Object.keys(design.partIds).length
			) {
				const { basis: _, ...settings } = design.brief.print;
				evaluated.report.print = await checkPrint(
					{ ...evaluated, partIds: design.partIds },
					settings,
					crypto.randomUUID(),
					signal,
				);
			}
			return {
				project,
				design,
				evaluated,
				outsideScope: [],
				label: next.label ?? "作品を開く",
				focus: undefined,
			};
		}
		const evaluated = await evaluate(design.recipe.source, expected, {
			processes,
			onMeasure: track ? () => track({ phase: "checking" }) : undefined,
			steps: design.recipe.steps,
			enforceChecks: false,
			// The library can start a blank workspace and navigation can return to
			// one. A modeling proposal must actually produce named geometry.
			allowEmpty:
				design.recipe.source === emptySource &&
				(prior !== undefined ||
					change.type === "new" ||
					(!candidate && (fresh || change.type === "constraints"))),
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
		if (design.textures) {
			const ids = new Set(Object.values(design.partIds));
			const textures = Object.fromEntries(
				Object.entries(design.textures).filter(([id]) => ids.has(id)),
			);
			design.textures = Object.keys(textures).length ? textures : undefined;
			if (design.textures) {
				evaluated.glb = textureGlb(
					evaluated.glb,
					design.partIds,
					textures,
					assets,
				);
				evaluated.partMeshes = meshes(evaluated.glb);
			}
		}
		if (design.brief) design.brief = bindBrief(design.brief, design.partIds);
		design.pivots = Object.fromEntries(
			Object.values(design.partIds).flatMap((id) => {
				const pivot = design.pivots[id];
				return pivot ? [[id, pivot]] : [];
			}),
		);
		design.differences = compareParts(
			{
				ids: fresh || switching ? {} : row.design.partIds,
				parts: fresh || switching ? {} : row.report.parts,
				pivots: row.design.pivots,
				meshes:
					!fresh && !switching && Object.keys(row.report.parts).length
						? meshes(row.draft?.glb ?? file(row.revision, "glb"))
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
		if (candidate && design.brief?.print && names.length) {
			const { basis: _, ...settings } = design.brief.print;
			await track?.({ phase: "printingCheck" });
			const result = await checkPrint(
				{ ...evaluated, partIds: design.partIds },
				printOptions.parse(settings),
				crypto.randomUUID(),
				signal,
			);
			if (
				!fresh &&
				!switching &&
				!settings.allowSplit &&
				design.differences.some(
					(d) => d.kind === "removed" || d.fields.includes("shape"),
				) &&
				names.length > Object.keys(row.design.partIds).length
			) {
				result.blockers.push("部品の分割が許可されていません");
				result.verdict = "failed";
			}
			evaluated.report.print = result;
			await track?.({
				phase: "printChecked",
				detail: `${result.units.length} 部品の印刷方向を比較`,
			});
		}
		await track?.(
			measured(evaluated.report, outsideScope.length),
			evaluated.png,
		);
		return {
			project,
			design,
			evaluated,
			outsideScope,
			label: next.label ?? evaluated.label ?? "形状を更新",
			focus: next.focus ?? (next.label ? undefined : evaluated.focus),
		};
	}
	const requests = schema.modelingRequests;
	function prepared(id: string) {
		const fixed = db.read
			.select()
			.from(requests)
			.where(eq(requests.id, id))
			.get();
		if (!fixed) throw new StudioError("依頼が見つかりません", 404);
		return fixed;
	}
	function working(base: number, parent?: Brief["parent"]): WorkingRow {
		const row = revision(base);
		if (!parent) return row;
		const { payload, glb, png } = candidates.snapshot(parent, base);
		const { source, sourceHash, report, design, project, previous } = payload;
		return {
			...row,
			source,
			sourceHash,
			report,
			design,
			draft: { project, previous, glb, png },
		};
	}
	async function prepareRequest(input: ModelingRequest) {
		const result = await db.write.execute((writer) =>
			writer.transaction(
				(tx) => {
					const existing = tx
						.select()
						.from(requests)
						.where(eq(requests.id, input.id))
						.get();
					if (existing) {
						if (requestSignature(existing.input) !== requestSignature(input))
							throw new StudioError("依頼 ID が使用済みです", 409);
						return { brief: existing.brief, created: false };
					}
					current(input.baseRevision);
					const row = working(input.baseRevision, input.parent);
					const target = row.draft?.project?.id ?? row.projectId;
					if (input.projectId !== undefined && input.projectId !== target)
						throw new StudioError("別の作品が開かれています", 409);
					const brief = buildBrief(input, row.design);
					tx.insert(requests).values({ id: input.id, input, brief }).run();
					recordActivity(tx, requestWork(input.id, input.baseRevision), {
						phase: "registered",
						checks: brief.requirements.length,
						detail:
							input.mode === "new"
								? "新しい作品"
								: input.parent
									? "案を調整"
									: "作品を調整",
					});
					return { brief, created: true };
				},
				{ behavior: "immediate" },
			),
		);
		if (result.created) notify();
		return result.brief;
	}
	async function reportProgress(input: ProgressReport) {
		const { baseRevision, requestId, message } = input;
		const result = await db.write.execute((writer) =>
			writer.transaction(
				(tx) => {
					current(baseRevision);
					const work = requestId
						? requestWork(requestId, baseRevision)
						: cliWork(baseRevision);
					if (requestId) {
						const fixed = prepared(requestId);
						if (
							fixed.input.baseRevision !== baseRevision ||
							fixed.attempts >= 3 ||
							(fixed.lastId &&
								!["failed", "invalid"].includes(
									candidates.get(fixed.lastId).status,
								))
						)
							throw new StudioError(
								"この依頼には作業報告を追加できません",
								409,
							);
					}
					const log = schema.modelingActivity;
					const last = tx
						.select({ event: log.event })
						.from(log)
						.where(eq(log.run, work.run))
						.orderBy(desc(log.seq))
						.limit(1)
						.get()?.event;
					if (last?.phase === "reported" && last.detail === message)
						return false;
					recordActivity(tx, work, { phase: "reported", detail: message });
					return true;
				},
				{ behavior: "immediate" },
			),
		);
		if (result) notify();
		return { baseRevision, requestId, recorded: true };
	}
	const candidates = candidateStore(db, {
		async prepare(request, signal, track) {
			const fixed =
				"requestId" in request && request.requestId
					? prepared(request.requestId)
					: undefined;
			const row = working(
				request.baseRevision,
				"prompt" in request ? request.parent : fixed?.brief.parent,
			);
			const result: Awaited<ReturnType<typeof prepare>> & {
				attempts?: number;
				review?: Review;
				change?: Edit["change"];
			} =
				"prompt" in request
					? await prepareAssistant(row, request, signal, track)
					: await prepare(
							row,
							request,
							(step) => track({ ...step, attempt: fixed?.attempts }),
							{ signal, brief: fixed?.brief },
						);
			const { design, evaluated, outsideScope, label } = result;
			const { source, sourceHash, engine, report, glb, png } = evaluated;
			let cumulativeDifferences = design.differences;
			const isNew = result.project.id === row.revision + 1;
			if (row.draft) {
				const original = revision(row.revision);
				cumulativeDifferences = compareParts(
					{
						ids: isNew ? {} : original.design.partIds,
						parts: isNew ? {} : original.report.parts,
						pivots: original.design.pivots,
						meshes:
							isNew || !Object.keys(original.report.parts).length
								? new Map()
								: meshes(file(original.revision, "glb")),
					},
					{
						ids: design.partIds,
						parts: report.parts,
						meshes: evaluated.partMeshes,
						pivots: design.pivots,
					},
				);
			}
			return {
				label,
				payload: {
					project: result.project,
					previous:
						!isNew || row.draft
							? editingContext(row.design, row.source)
							: undefined,
					cumulativeDifferences,
					attempts: fixed?.attempts ?? result.attempts,
					review: result.review,
					change: result.change,
					glbHash: new Bun.CryptoHasher("sha256").update(glb).digest("hex"),
					source,
					sourceHash,
					engine,
					report,
					design,
					outsideScope,
				},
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
		row: WorkingRow,
		request: AssistantRequest,
		signal: AbortSignal,
		track: Track,
	) {
		if (!assistant) throw new StudioError("LLM が設定されていません", 503);
		const png = (buffer: Buffer) =>
			`data:image/png;base64,${buffer.toString("base64")}`;
		const scene = request.newProject
			? { revision: row.revision, source: emptySource, partIds: {} }
			: {
					revision: row.revision,
					source: row.source,
					recipeSource: row.design.recipe?.source,
					...editingContext(row.design, row.source),
					partNumbers: Object.keys(row.design.partIds).map((name, i) => ({
						number: i + 1,
						name,
					})),
					constraints: row.design.constraints,
					previous: row.draft?.previous,
					priorBrief: row.design.brief,
					parts: row.report.parts,
					contacts: row.report.contacts,
					sections: row.report.sections,
				};
		// A draft has its own frozen view. Never send a different open work as context.
		const image = row.draft
			? png(row.draft.png)
			: request.newProject
				? undefined
				: request.image;
		const frozen = {
			...request,
			image,
			view: request.newProject || row.draft ? undefined : request.view,
		};
		if (assistant.plan) await track({ phase: "planning" });
		const plan = await assistant.plan?.({ request: frozen, scene }, signal);
		if (plan?.question) throw new Clarification(plan.question);
		if (
			request.print &&
			plan?.print?.objective === "requireZero" &&
			request.print.objective !== "requireZero"
		)
			throw new Clarification(
				"画面ではサポート材の削減を選んでいます。ゼロ必須は形状検査では確認できません。比較を続けますか？",
			);
		const scope =
			request.selectedOnly && request.selectedId
				? [request.selectedId]
				: plan?.scope;
		const brief =
			plan || request.newProject || request.parent || request.print
				? buildBrief(
						{
							id: request.id,
							baseRevision: row.revision,
							prompt: request.prompt,
							mode: request.newProject ? "new" : "edit",
							parent: request.parent,
							view: frozen.view,
							requirements: plan?.requirements ?? [],
							amendments: plan?.amendments ?? [],
							assumptions: plan?.assumptions ?? [],
							roles: plan?.roles ?? {},
							print: request.print ? undefined : plan?.print,
							scope,
						},
						row.design,
						request.print,
					)
				: undefined;
		let feedback: unknown;
		let lastImage = image;
		let lastInvalid:
			| (Awaited<ReturnType<typeof prepare>> & {
					attempts: number;
					review?: Review;
					change: Edit["change"];
			  })
			| undefined;
		const attempted = new Set<string>();
		let best: typeof lastInvalid | undefined;
		let bestRisk: number[] = [];
		const attempts: NonNullable<PrintReport["attempts"]> = [];
		for (let attempt = 1; attempt <= 3; attempt++) {
			signal.throwIfAborted();
			let change: Edit["change"] | undefined;
			let repeated = false;
			const progress: Track = (step, png) => track({ ...step, attempt }, png);
			await progress({
				phase: "designing",
				checks: brief?.requirements.length,
			});
			try {
				const suggested = suggestion.parse(
					await assistant.suggest(
						{
							request: frozen,
							scene: { ...scene, brief },
							feedback,
							image: lastImage,
						},
						signal,
					),
				);
				change = suggested.change;
				if (
					!proposalChange.safeParse(change).success ||
					(change.type === "createProject") !== !!request.newProject
				)
					throw new StudioError("依頼された作品だけを変更してください");
				const signature = requestSignature(change);
				repeated = attempted.has(signature);
				if (repeated && best) return { ...best, attempts: attempt };
				if (repeated && lastInvalid)
					return { ...lastInvalid, attempts: attempt };
				if (repeated)
					throw new StudioError(
						"同じ変更では改善できません。前の案と条件を確認してください",
					);
				attempted.add(signature);
				const next = await prepare(
					row,
					{
						baseRevision: row.revision,
						actor: "web",
						change,
						expectations: suggested.expectations,
						scope: brief?.scope ?? scope,
					},
					progress,
					{ signal, brief },
				);
				const { report } = next.evaluated;
				lastImage = png(next.evaluated.png);
				const failed = report.checks.filter((c) => !c.passed);
				const print = report.print;
				const measurable =
					!failed.length &&
					!next.outsideScope.length &&
					!print?.blockers.length;
				if (measurable && assistant.review)
					await progress({ phase: "reviewing" });
				const review = measurable
					? await assistant.review?.(
							{
								request: frozen,
								scene: {
									brief,
									change,
									differences: next.design.differences,
									report: print
										? { ...report, print: printSummary(print) }
										: report,
								},
								image: lastImage,
							},
							signal,
						)
					: undefined;
				const evaluated = { ...next, attempts: attempt, review, change };
				const score = print && printScore(print);
				if (print && score) {
					attempts.push({
						attempt,
						geometryHash: print.geometryHash,
						goalsMet: measurable && review?.passed !== false,
						peakMm2: score.peak,
						totalMm2: score.total,
						advice: suggested.printAdvice,
					});
					print.attempts = attempts;
				}
				if (measurable && review?.passed !== false) {
					if (!print || !score) return evaluated;
					if (best && compareScore(score.rank, bestRisk) >= 0)
						return { ...best, attempts: attempt };
					best = evaluated;
					bestRisk = score.rank;
					if (
						(score.total !== null && score.total <= 1e-6) ||
						attempt === 3 ||
						(print.options.unitMode === "undecided" && print.units.length > 1)
					)
						return evaluated;
				}
				if (attempt === 3 || print?.options.objective === "requireZero")
					return best ? { ...best, attempts: attempt } : evaluated;
				lastInvalid = { ...next, attempts: attempt, review, change };
				await progress({
					phase: "retrying",
					detail: next.outsideScope.length
						? "変更範囲を修正"
						: failed.length
							? `未達の条件 ${failed.length} 件を修正`
							: print
								? "印刷時の張り出しと接地を見直し"
								: "外観を見直し",
				});
				feedback = {
					change,
					failed,
					outsideScope: next.outsideScope,
					review,
					contacts: report.contacts,
					print: print ? printSummary(print) : undefined,
					remainingAttempts: 3 - attempt,
				};
			} catch (e) {
				if (best && !signal.aborted) return { ...best, attempts: attempt };
				if (
					signal.aborted ||
					attempt === 3 ||
					(e instanceof StudioError && e.status === 503) ||
					repeated
				)
					throw e;
				await progress({ phase: "retrying", detail: "操作を見直し" });
				feedback = {
					change,
					error: e instanceof Error ? e.message : "入力を評価できません",
				};
			}
		}
		throw new StudioError("有効な候補を作成できません");
	}
	function ask(request: AssistantRequest) {
		if (!assistant) throw new StudioError("LLM が設定されていません", 503);
		const receipt = candidates.replay(request);
		if (receipt) return Promise.resolve(receipt);
		const base = working(request.baseRevision, request.parent);
		if (
			request.newProject &&
			(request.selectedId || request.selectedOnly || request.parent)
		)
			throw new StudioError("新規作品と編集元は同時に指定できません", 409);
		const selected =
			request.selectedId &&
			base.design.partIds[resolvePart(base.design.partIds, request.selectedId)];
		if (request.selectedOnly && !selected)
			throw new StudioError("対象の部品を選択してください", 400);
		return candidates.start(
			{ ...request, selectedId: selected || null },
			selected || null,
			request,
		);
	}

	function propose(request: Proposal, basedOn = selectedId) {
		const receipt = candidates.replay(request);
		if (receipt) return Promise.resolve(receipt);
		const brief = request.requestId
			? prepared(request.requestId).brief
			: undefined;
		if (brief) {
			if (
				brief.baseRevision !== request.baseRevision ||
				(brief.mode === "new") !== (request.change.type === "createProject") ||
				!proposalChange.safeParse(request.change).success
			)
				throw new StudioError("依頼と操作の対象が一致しません", 409);
			if (brief.parent) basedOn = null;
		}
		const base = working(request.baseRevision, brief?.parent);
		const fresh =
			request.change.type === "createProject" ||
			request.change.type === "new" ||
			request.change.type === "openProject";
		if (fresh && (request.selectedId || request.scope))
			throw new StudioError("作品と部品は同時に指定できません", 409);
		if (fresh) basedOn = null;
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
		const declared = request.scope?.map(ref);
		if (
			brief?.scope &&
			(declared?.some((id) => !brief.scope?.includes(id)) ||
				(request.selectedId && !brief.scope.includes(request.selectedId)))
		)
			throw new StudioError("依頼の変更範囲を広げることはできません", 409);
		const scope = declared ?? brief?.scope;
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
				expectations: fresh
					? request.expectations
					: mapChecks(request.expectations, ref),
			},
			basedOn,
			request,
		);
	}

	const printing = printStore(
		db,
		(n) => {
			const row = revision(n);
			return { ...row, partIds: row.design.partIds, glb: file(n, "glb") };
		},
		notify,
	);
	return {
		sceneId,
		assets,
		printing,
		library,
		listCandidates: () =>
			candidates.list(library.candidateFilter(head().projectId)),
		async manage(input: Parameters<typeof library.manage>[0]) {
			const result = await library.manage(input, !!busy);
			notify();
			return result;
		},
		read,
		saved(number: number) {
			const row = revision(number);
			const glbHash = new Bun.CryptoHasher("sha256")
				.update(file(number, "glb"))
				.digest("hex");
			return {
				...describeRevision(row),
				recipeSource: row.design.recipe?.source,
				glbHash,
			};
		},
		candidates,
		assistantModel: assistant?.model ?? null,
		prepareRequest,
		reportProgress,
		activity(): ActivityFeed {
			const { projectId, revision } = head();
			const events = activity.list(projectId);
			const active = new Set(candidates.active());
			return {
				projectId,
				revision,
				events,
				active: [
					...printing.active(projectId),
					...new Set(
						events
							.filter(
								({ run, event }) =>
									(event.candidateId && active.has(event.candidateId)) ||
									(busy === "cli" && run === cliWork(revision).run),
							)
							.map((e) => e.run),
					),
				],
			};
		},
		ask,
		propose,
		rebase(id: string, newId: string, baseRevision: number) {
			const previous = candidates.request(id);
			if (
				("requestId" in previous.request && previous.request.requestId) ||
				("parent" in previous.request && previous.request.parent)
			)
				throw new StudioError(
					"最新の作品を確認し、変更量を再計算して依頼してください",
					409,
				);
			if (
				revision(previous.request.baseRevision).projectId !==
				revision(baseRevision).projectId
			)
				throw new StudioError("別作品の候補です", 409);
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
		exportModel(
			number: number,
			format: Parameters<typeof exportModel>[1],
			signal?: AbortSignal,
		) {
			const row = revision(number);
			if (row.engine === animatedEngine)
				throw new StudioError("GLB 版は GLB で保存してください");
			return exportModel(row.source, format, processes, signal);
		},
		file,
		// Trusted local imports use the same version check, project and history as edits.
		async saveAnimation(
			base: number,
			projectId: number,
			glb: Buffer<ArrayBuffer>,
			png: Buffer<ArrayBuffer>,
			label: string,
		) {
			const row = current(base);
			if (
				busy ||
				row.projectId !== projectId ||
				library.get(projectId).latest !== base
			)
				throw new StudioError("作品または版を確認してください", 409);
			if (
				row.design.constraints.length ||
				row.design.brief?.requirements.length ||
				row.design.brief?.print
			)
				throw new StudioError(
					"継続する検査条件がある作品です。別作品に取り込んでください",
					409,
				);
			const evaluated = animatedSnapshot(glb, png);
			const design: Design = {
				...emptyDesign,
				selectedId: null,
				navigation: { undo: base, redo: [] },
				partIds: partIds(
					row.design.partIds,
					Object.keys(evaluated.report.parts),
					base + 1,
				),
			};
			busy = "cli";
			try {
				await commit(
					base,
					"cli",
					label,
					design,
					evaluated,
					library.get(projectId),
					cliWork(base),
				);
				selectedId = null;
				return read();
			} finally {
				busy = null;
				notify();
			}
		},
		async edit(edit: Edit) {
			const row = current(edit.baseRevision);
			if (busy) throw new StudioError("別の編集を評価中です", 409);
			const before = selectionVersion;
			busy = edit.actor;
			const work = edit.actor === "cli" ? cliWork(row.revision) : undefined;
			const track: Track | undefined = work
				? async (step) => {
						await db.write.execute((tx) => recordActivity(tx, work, step));
						notify();
					}
				: undefined;
			let error: string | undefined;
			try {
				notify();
				const { project, design, evaluated, outsideScope, label, focus } =
					await prepare(row, edit, track);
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
					edit.change.type === "openProject"
						? (design.selectedId ?? null)
						: before === selectionVersion
							? (resolvedFocus ?? selectedId)
							: selectedId;
				design.selectedId =
					previous === null || Object.values(design.partIds).includes(previous)
						? previous
						: (Object.values(design.partIds)[0] ?? null);
				await commit(
					row.revision,
					edit.actor,
					label,
					design,
					evaluated,
					project,
					work,
				);
				selectedId =
					selectionVersion === before ? design.selectedId : selectedId;
				if (selectedId && !nameFor(design.partIds, selectedId))
					selectedId = design.selectedId;
				return read();
			} catch (e) {
				error = e instanceof StudioError ? e.message : "編集に失敗しました";
				await track?.({ phase: "failed" });
				throw e;
			} finally {
				busy = null;
				notify(error);
			}
		},
	};
}
export type Studio = Awaited<ReturnType<typeof studio>>;
