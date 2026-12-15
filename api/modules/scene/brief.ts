import type { Brief, ModelingRequest } from "../../../shared/schemas/candidate";
import type { PrintOptions } from "../../../shared/schemas/print";
import { type Design, mapCheck, nameFor, resolvePart } from "./design";
import { parameters, StudioError } from "./document";

export function editingContext(design: Design, source: string) {
	return {
		partIds: design.partIds,
		pivots: design.pivots,
		params: parameters(design.recipe?.source ?? source),
		steps: design.recipe?.steps ?? [],
	};
}

// Resolve existing names once. A first draft can only have names until its
// meshes exist. Bind those names to stable IDs before the next user turn.
export function bindBrief(brief: Brief, ids: Design["partIds"]): Brief {
	const bind = (ref: string) => {
		const name = nameFor(ids, ref);
		return name ? (ids[name] ?? ref) : ref;
	};
	return {
		...brief,
		...(brief.print
			? {
					print: {
						...brief.print,
						orientation:
							brief.print.orientation.mode === "fixed" &&
							brief.print.orientation.byPart
								? {
										...brief.print.orientation,
										byPart: Object.fromEntries(
											Object.entries(brief.print.orientation.byPart).map(
												([ref, rotation]) => [bind(ref), rotation],
											),
										),
									}
								: brief.print.orientation,
						protectedFaces: brief.print.protectedFaces.map((face) => ({
							...face,
							part: bind(face.part),
						})),
					},
				}
			: {}),
		roles: Object.fromEntries(
			Object.entries(brief.roles).map(([key, role]) => [bind(key), role]),
		),
		requirements: brief.requirements.map(({ quote, check }) => ({
			quote,
			check: mapCheck(check, bind),
		})),
	};
}

export function buildBrief(
	input: ModelingRequest,
	design: Design,
	ui?: PrintOptions,
): Brief {
	const { amendments, requirements, scope, ...data } = input;
	const fresh = input.mode === "new";
	if (fresh && (scope || input.parent || input.projectId))
		throw new StudioError(
			"新規作品には元の作品・案・部品を指定できません",
			409,
		);
	const previous = fresh ? undefined : design.brief;
	if (input.print && !input.prompt.includes(input.print.basis.quote))
		throw new StudioError(
			"印刷条件の根拠を今回の依頼から引用してください",
			400,
		);
	const print: Brief["print"] = ui
		? { ...ui, basis: { kind: "ui" } }
		: (input.print ?? previous?.print);
	const inherited = previous?.requirements ?? [];
	const changes: Brief["changes"] = [];
	const seen = new Set<number>();
	for (const amendment of amendments) {
		const original = inherited[amendment.index];
		if (!original || seen.has(amendment.index))
			throw new StudioError("更新する条件の番号を確認してください", 400);
		seen.add(amendment.index);
		changes.push({ ...amendment, previous: original });
	}
	for (const { quote } of [...requirements, ...amendments]) {
		if (!input.prompt.includes(quote))
			throw new StudioError(
				"必須条件の根拠は今回の依頼から引用してください",
				400,
			);
	}
	const goals = [
		...inherited.flatMap((old, i) => {
			const amendment = changes.find((c) => c.index === i);
			if (!amendment) return [old];
			return amendment.check
				? [{ quote: amendment.quote, check: amendment.check }]
				: [];
		}),
		...requirements,
	];
	if (goals.length > 32) throw new StudioError("必須条件は32件までです", 400);
	const brief: Brief = {
		...data,
		...(print ? { print } : {}),
		...((ui || input.print) && previous?.print
			? { previousPrint: previous.print }
			: {}),
		requirements: goals,
		changes,
		scope: scope?.map(
			(ref) => design.partIds[resolvePart(design.partIds, ref)] ?? ref,
		),
		roles: { ...previous?.roles, ...input.roles },
		assumptions: [
			...new Set([...(previous?.assumptions ?? []), ...data.assumptions]),
		].slice(-16),
	};
	return bindBrief(brief, fresh ? {} : design.partIds);
}
