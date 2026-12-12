import { z } from "zod";

const number = z.number().min(-1e6).max(1e6);
const vec = z.tuple([number, number, number]);
const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
const revision = z.int().positive();
export const sourceText = z
	.string()
	.min(1)
	.refine((s) => s.isWellFormed(), "Invalid Unicode")
	.refine((s) => new TextEncoder().encode(s).length <= 65536, "64 KiB limit");

export const expectations = z
	.array(
		z.discriminatedUnion("kind", [
			z.strictObject({
				kind: z.literal("size"),
				part: name,
				mm: vec,
				toleranceMm: number.nonnegative(),
			}),
			z.strictObject({ kind: z.literal("contact"), a: name, b: name }),
			z.strictObject({
				kind: z.literal("slope"),
				part: name,
				axis: z.enum(["x", "y"]),
				zMm: z.tuple([number, number]).refine(([a, b]) => b > a),
				degrees: number.min(-90).max(90),
				toleranceDeg: number.nonnegative(),
			}),
		]),
	)
	.max(32);
export const change = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("replace"), source: sourceText }),
	z.strictObject({ type: z.literal("restore"), revision }),
	z.strictObject({
		type: z.literal("params"),
		values: z.record(name, number).refine((v) => Object.keys(v).length > 0),
	}),
	z.strictObject({
		type: z.literal("add"),
		shape: z.enum(["box", "cyl", "sphere"]),
	}),
	z.strictObject({ type: z.literal("remove"), part: name }),
	z.strictObject({ type: z.literal("translate"), part: name, deltaMm: vec }),
	z.strictObject({ type: z.literal("rotate"), part: name, degrees: vec }),
	z.strictObject({
		type: z.literal("scale"),
		part: name,
		factors: vec.refine((v) => v.every((n) => n > 0)),
	}),
	z.strictObject({
		type: z.literal("color"),
		part: name,
		hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	}),
]);
export const edit = z.strictObject({
	baseRevision: revision,
	actor: z.enum(["web", "cli"]),
	change,
	expectations: expectations.default([]),
});
export const select = z.strictObject({
	baseRevision: revision,
	part: name.nullable(),
});
export type Change = z.infer<typeof change>;
export type Edit = z.infer<typeof edit>;
export type Checks = z.infer<typeof expectations>;
export type Vec = z.infer<typeof vec>;
export type Part = {
	size: Vec;
	bbox_min: Vec;
	bbox_max: Vec;
	volume: number;
	tris: number;
	watertight: boolean;
	non_manifold_edges: number;
	boundary_edges: number;
	components: number;
};
export type Report = {
	parts: Record<string, Part>;
	warnings: string[];
	queries: string[];
	contacts: { a: string; b: string; kind: string; min_distance: number }[];
	findings: {
		code: string;
		message: string;
		severity: string;
		part?: string;
	}[];
	isolated: string[];
	checks: {
		expected: Checks[number];
		actual: number | string | Vec | null;
		passed: boolean;
	}[];
};
export type HistoryEntry = {
	revision: number;
	actor: string;
	label: string;
	createdAt: string;
};
export type Scene = HistoryEntry & {
	source: string;
	sourceHash: string;
	engine: string;
	report: Report;
	params: Record<string, number>;
	selected: string | null;
	history: HistoryEntry[];
};
export type Signal = {
	revision: number;
	selected: string | null;
	busy: string | null;
	error?: string;
};

export function center(part: Part): Vec {
	return ([0, 1, 2] as const).map(
		(i) => (part.bbox_min[i] + part.bbox_max[i]) / 2,
	) as Vec;
}
