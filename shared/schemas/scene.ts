import { z } from "zod";
import type { Brief } from "./candidate";
import type { PrintReport } from "./print";
import { surfaceTexture, type TextureBindings } from "./texture";

const number = z.number().min(-1e6).max(1e6);
const vec = z.tuple([number, number, number]);
const dimension = number.positive();
const size = z.tuple([dimension, dimension, dimension]);
const axis = z.enum(["x", "y", "z"]);
const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
export const partId = z.string().regex(/^part-[1-9]\d*-[a-zA-Z]\w{0,63}$/);
export const partRef = z.union([name, partId]);
const revision = z.int().positive();
export const rotationPivot = z.enum(["center", "bottom", "origin"]);
export type RotationPivot = z.infer<typeof rotationPivot>;
export const sourceText = z
	.string()
	.min(1)
	.refine((s) => s.isWellFormed(), "Invalid Unicode")
	.refine((s) => new TextEncoder().encode(s).length <= 65536, "64 KiB limit");

export const expectations = z
	.array(
		z.discriminatedUnion("kind", [
			z.strictObject({
				kind: z.literal("span"),
				part: partRef,
				axis,
				mm: dimension,
				toleranceMm: number.nonnegative(),
			}),
			z.strictObject({
				kind: z.literal("hole"),
				part: partRef,
				centerMm: z.tuple([number, number]),
				diameterMm: dimension,
				toleranceMm: number.nonnegative(),
			}),
			z.strictObject({
				kind: z.literal("tray"),
				part: partRef,
				wallMm: dimension,
				bottomMm: dimension,
				toleranceMm: number.nonnegative(),
			}),
			z.strictObject({
				kind: z.literal("bottom"),
				part: partRef,
				mm: vec,
				toleranceMm: number.nonnegative(),
			}),
			z.strictObject({
				kind: z.literal("size"),
				part: partRef,
				mm: vec,
				toleranceMm: number.nonnegative(),
			}),
			z.strictObject({ kind: z.literal("contact"), a: partRef, b: partRef }),
			z.strictObject({
				kind: z.literal("slope"),
				part: partRef,
				axis: z.enum(["x", "y"]),
				zMm: z.tuple([number, number]).refine(([a, b]) => b > a),
				degrees: number.min(-90).max(90),
				toleranceDeg: number.nonnegative(),
			}),
			z.strictObject({
				kind: z.literal("section"),
				part: partRef,
				zMm: number,
				loops: z.int().nonnegative(),
			}),
		]),
	)
	.max(32);
const geometryChanges = [
	z.strictObject({
		type: z.literal("add"),
		shape: z.enum(["box", "cyl", "sphere"]),
		name: name.optional(),
		sizeMm: size.optional(),
		atMm: vec.optional(),
	}),
	z.strictObject({ type: z.literal("remove"), part: partRef }),
	z.strictObject({ type: z.literal("rename"), part: partRef, name }),
	z.strictObject({ type: z.literal("translate"), part: partRef, deltaMm: vec }),
	z.strictObject({
		type: z.literal("rotate"),
		part: partRef,
		degrees: vec,
		pivot: rotationPivot.optional(),
	}),
	z.strictObject({
		type: z.literal("scale"),
		part: partRef,
		factors: vec.refine((v) => v.every((n) => n > 0)),
	}),
	z.strictObject({
		type: z.literal("color"),
		part: partRef,
		hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
	}),
	z.strictObject({
		type: z.literal("boolean"),
		part: partRef,
		tool: partRef,
		operation: z.enum(["cut", "add", "intersect"]),
		keepTool: z.boolean().optional(),
	}),
	z.strictObject({
		type: z.literal("bevel"),
		part: partRef,
		edges: z.enum(["vertical", "all", "top_rim"]),
		widthMm: dimension,
		segs: z.int().min(1).max(32),
	}),
	z.strictObject({
		type: z.literal("shell"),
		part: partRef,
		wallMm: dimension,
		openTop: z.boolean(),
	}),
	z.strictObject({
		type: z.literal("array"),
		part: partRef,
		count: z.int().min(2).max(64),
		stepMm: vec,
	}),
	z.strictObject({ type: z.literal("mirror"), part: partRef, axis }),
	z.strictObject({
		type: z.literal("extrude"),
		part: partRef,
		face: z.enum(["top", "bottom", "front", "back", "left", "right"]),
		distanceMm: number,
	}),
	z.strictObject({
		type: z.literal("inset"),
		part: partRef,
		face: z.enum(["top", "bottom", "front", "back", "left", "right"]),
		widthMm: dimension,
		depthMm: number,
	}),
	z.strictObject({
		type: z.literal("align"),
		part: partRef,
		axis,
		anchor: z.enum(["min", "center", "max"]),
		valueMm: number,
	}),
	z.strictObject({ type: z.literal("section"), part: partRef, zMm: number }),
] as const;
export type GeometryChange = z.infer<(typeof geometryChanges)[number]>;
const singleChange = z.discriminatedUnion("type", [
	...geometryChanges,
	z.strictObject({
		type: z.literal("updateStep"),
		index: z.int().nonnegative(),
		step: z.discriminatedUnion("type", geometryChanges),
	}),
	z.strictObject({
		type: z.literal("replace"),
		source: sourceText,
		renames: z.record(partRef, name).optional(),
	}),
	z.strictObject({
		type: z.literal("reorder"),
		from: z.int().nonnegative(),
		to: z.int().nonnegative(),
	}),
	z.strictObject({
		type: z.literal("params"),
		values: z.record(name, number).refine((v) => Object.keys(v).length > 0),
	}),
	z.strictObject({
		type: z.literal("pivot"),
		part: partRef,
		pivot: rotationPivot,
	}),
]);
const title = z.string().trim().min(1).max(120);
export const proposalChange = z.discriminatedUnion("type", [
	...singleChange.options,
	z.strictObject({
		type: z.literal("createProject"),
		title,
		source: sourceText,
	}),
	z.strictObject({
		type: z.literal("batch"),
		changes: z.array(singleChange).min(1).max(12),
	}),
]);
export const manageProject = z.strictObject({
	id: z.uuid(),
	baseRevision: revision,
	projectId: revision,
	version: revision,
	action: z.discriminatedUnion("type", [
		z.strictObject({ type: z.literal("rename"), title }),
		z.strictObject({ type: z.literal("delete") }),
	]),
});
export type Project = {
	id: number;
	title: string;
	latest: number;
	version: number;
	updatedAt: string;
	size: Vec | null;
};
export type ProjectVersion = {
	projectId: number;
	revision: number;
	title: string;
	createdAt: string;
	size: Vec | null;
};
export const change = z.discriminatedUnion("type", [
	...proposalChange.options,
	z.strictObject({
		type: z.literal("texture"),
		bindings: z
			.array(
				z.strictObject({ part: partRef, texture: surfaceTexture.nullable() }),
			)
			.min(1)
			.max(256),
	}),

	z.strictObject({
		type: z.literal("openProject"),
		projectId: revision,
		revision,
	}),
	z.strictObject({ type: z.literal("restore"), revision }),
	z.strictObject({ type: z.literal("new") }),
	z.strictObject({ type: z.literal("undo") }),
	z.strictObject({ type: z.literal("redo") }),
	z.strictObject({ type: z.literal("constraints"), checks: expectations }),
]);
export const edit = z.strictObject({
	baseRevision: revision,
	actor: z.enum(["web", "cli"]),
	change,
	expectations: expectations.default([]),
	scope: z.array(partRef).min(1).max(256).optional(),
});
export const select = z.strictObject({
	baseRevision: revision,
	part: partRef.nullable(),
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
	surface_area?: number;
	tris: number;
	watertight: boolean;
	non_manifold_edges: number;
	boundary_edges: number;
	components: number;
	bottomCenter?: Vec;
};
export type Section = {
	part: string;
	zMm: number;
	loops: number | null;
	text: string | null;
};
export type PartDifference = {
	id: string;
	name: string;
	previousName?: string;
	kind: "added" | "removed" | "modified";
	fields: Array<"name" | "position" | "shape" | "material" | "pivot">;
	beforeSizeMm?: Vec;
	afterSizeMm?: Vec;
};
export type Report = {
	print?: PrintReport;
	parts: Record<string, Part>;
	warnings: string[];
	queries: string[];
	executionQueries?: string[];
	sections?: Section[];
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
		actual: number | string | number[] | null;
		deviation?: number | number[];
		hint?: string;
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
	textures?: TextureBindings;
	brief?: Brief;
	projectId: number;
	projectTitle: string;
	project: Project;
	sceneId: string;
	source: string;
	sourceHash: string;
	engine: string;
	report: Report;
	params: Record<string, number>;
	selected: string | null;
	partIds: Record<string, string>;
	constraints: Checks;
	pivots: Record<string, RotationPivot>;
	differences: PartDifference[];
	steps: GeometryChange[];
	undoRevision: number | null;
	redoRevision: number | null;
	history: HistoryEntry[];
};
export type Signal = {
	selectedId?: string | null;
	libraryVersion?: number;
	sceneId: string;
	revision: number;
	selected: string | null;
	busy: string | null;
	error?: string;
	candidateVersion?: number;
	activityVersion?: number;
};

export function center(part: Part): Vec {
	return ([0, 1, 2] as const).map(
		(i) => (part.bbox_min[i] + part.bbox_max[i]) / 2,
	) as Vec;
}

export function rotationPoint(part: Part, pivot: RotationPivot): Vec {
	if (pivot === "origin") return [0, 0, 0];
	if (pivot === "bottom" && part.bottomCenter) return part.bottomCenter;
	return center(part);
}
