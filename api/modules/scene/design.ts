import type {
	Checks,
	GeometryChange,
	Part,
	PartDifference,
	RotationPivot,
} from "../../../shared/schemas/scene";
import { StudioError } from "./document";
import { type PartMesh, sameShape } from "./mesh";

export type Recipe = { source: string; steps: GeometryChange[] };

export type Design = {
	partIds: Record<string, string>;
	constraints: Checks;
	pivots: Record<string, RotationPivot>;
	differences: PartDifference[];
	recipe?: Recipe;
	selectedId?: string | null;
	navigation?: { undo: number | null; redo: number[] };
};

export const emptyDesign: Design = {
	partIds: {},
	constraints: [],
	pivots: {},
	differences: [],
};

export function nameFor(parts: Design["partIds"], ref: string) {
	return Object.hasOwn(parts, ref)
		? ref
		: Object.keys(parts).find((name) => parts[name] === ref);
}

export function resolvePart(parts: Design["partIds"], ref: string) {
	const name = nameFor(parts, ref);
	if (name === undefined)
		throw new StudioError("部品が見つかりません", 404, { part: ref });
	return name;
}

export function mapChecks(
	checks: Checks,
	resolve: (part: string) => string,
): Checks {
	return checks.map((check) =>
		check.kind === "contact"
			? { ...check, a: resolve(check.a), b: resolve(check.b) }
			: { ...check, part: resolve(check.part) },
	);
}

export function partIds(
	previous: Design["partIds"],
	names: string[],
	revision: number,
) {
	return Object.fromEntries(
		names.map((name) => {
			const existing = Object.hasOwn(previous, name)
				? previous[name]
				: undefined;
			return [name, existing ?? `part-${revision}-${name}`];
		}),
	);
}

export function remapNames(
	previous: Design["partIds"],
	changes: Record<string, string>,
) {
	const names = new Map(Object.entries(previous));
	const updates = new Map<string, string>();
	for (const [old, next] of Object.entries(changes)) {
		const name = resolvePart(previous, old);
		if (
			updates.has(name) ||
			names.has(next) ||
			[...updates.values()].includes(next)
		)
			throw new StudioError("改名先が重複しています", 422, {
				part: old,
				name: next,
			});
		updates.set(name, next);
	}
	for (const [name, target] of updates) {
		const id = names.get(name);
		if (!id) throw new StudioError("改名元の ID を確認できません");
		names.delete(name);
		names.set(target, id);
	}
	return { partIds: Object.fromEntries(names), renames: updates };
}

type Compared = {
	ids: Design["partIds"];
	parts: Record<string, Part>;
	meshes: Map<string, PartMesh>;
	pivots?: Design["pivots"];
};

export function compareParts(before: Compared, after: Compared) {
	const oldNames = new Map(
		Object.entries(before.ids).map(([name, id]) => [id, name]),
	);
	const newNames = new Map(
		Object.entries(after.ids).map(([name, id]) => [id, name]),
	);
	const differences: PartDifference[] = [];
	for (const id of new Set([...oldNames.keys(), ...newNames.keys()])) {
		const old = oldNames.get(id),
			name = newNames.get(id);
		const beforeSizeMm = old ? before.parts[old]?.size : undefined;
		const afterSizeMm = name ? after.parts[name]?.size : undefined;
		if (old && name) {
			const previous = before.meshes.get(old),
				next = after.meshes.get(name);
			if (!previous || !next)
				throw new StudioError("比較に必要なメッシュがありません", 422, {
					part: name,
				});
			const fields: PartDifference["fields"] = [];
			if (old !== name) fields.push("name");
			if (
				previous.position.some(
					(n, i) => Math.abs(n - (next.position[i] ?? 0)) > 0.00002,
				)
			)
				fields.push("position");
			if (!sameShape(previous, next)) fields.push("shape");
			if (previous.material !== next.material) fields.push("material");
			if (
				(before.pivots?.[id] ?? "center") !== (after.pivots?.[id] ?? "center")
			)
				fields.push("pivot");
			if (fields.length)
				differences.push({
					id,
					name,
					previousName: old === name ? undefined : old,
					kind: "modified",
					fields,
					beforeSizeMm,
					afterSizeMm,
				});
		} else if (name) {
			differences.push({ id, name, kind: "added", fields: [], afterSizeMm });
		} else if (old) {
			differences.push({
				id,
				name: old,
				kind: "removed",
				fields: [],
				beforeSizeMm,
			});
		}
	}
	return differences;
}
