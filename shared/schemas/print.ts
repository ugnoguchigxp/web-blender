import { z } from "zod";
import type { Vec } from "./scene";

const length = z.number().positive().max(10000);
const point = z.tuple([z.number(), z.number(), z.number()]);
const ref = z.string().regex(/^(part-[1-9]\d*-)?[a-zA-Z]\w{0,63}$/);
const quaternion = z
	.tuple([z.number(), z.number(), z.number(), z.number()])
	.refine(
		(q) => Math.abs(Math.hypot(...q) - 1) < 1e-6,
		"単位四元数を指定してください",
	);
export const printProfile = z.strictObject({
	nozzleMm: length.default(0.4),
	lineWidthMm: length.default(0.45),
	layerMm: length.min(0.01).default(0.2),
	firstLayerMm: length.min(0.01).optional(),
	minSlopeDeg: z.number().min(1).max(90).default(45),
	bedMm: z.tuple([length, length, length]).optional(),
	marginMm: z.number().min(0).max(1000).default(0),
	bridgeMm: length.optional(),
	minWallMm: length.optional(),
	clearanceMm: length.optional(),
	material: z.string().trim().min(1).max(60).optional(),
});
export const printOptions = z.strictObject({
	objective: z.enum(["minimize", "requireZero"]).default("minimize"),
	profileId: z.literal("fdm").nullable().default(null),
	profile: printProfile.prefault({}),
	unitMode: z.enum(["single", "separate", "undecided"]).default("undecided"),
	allowSplit: z.boolean().default(false),
	orientation: z
		.discriminatedUnion("mode", [
			z.strictObject({ mode: z.literal("axis6") }),
			z.strictObject({
				mode: z.literal("fixed"),
				rotation: quaternion,
				byPart: z.record(ref, quaternion).optional(),
			}),
		])
		.default({ mode: "axis6" }),
	protectedFaces: z
		.array(
			z.strictObject({
				part: ref,
				pointMm: point,
				normal: point.refine((n) => Math.abs(Math.hypot(...n) - 1) < 1e-6),
			}),
		)
		.max(32)
		.default([]),
});
export const printIntent = printOptions.extend({
	basis: z.strictObject({
		kind: z.literal("prompt"),
		quote: z.string().trim().min(1).max(500),
	}),
});
export type PrintOptions = z.infer<typeof printOptions>;
export type PrintProfile = z.infer<typeof printProfile>;
export type Rotation = [number, number, number, number];

export const directions = [
	"+Z",
	"-Z",
	"+X",
	"-X",
	"+Y",
	"-Y",
	"fixed",
] as const;
export type Direction = (typeof directions)[number];
export const printHash = z.string().regex(/^[a-f0-9]{64}$/);
export const startPrint = z.strictObject({
	runId: z.uuid(),
	projectId: z.int().positive(),
	revision: z.int().positive(),
	glbHash: printHash,
	print: printOptions,
});
export const selectPrint = z.strictObject({
	hash: printHash,
	poses: z.array(z.enum(directions)).min(1).max(256),
});
export type StartPrint = z.infer<typeof startPrint>;
export type PrintFinding = {
	code:
		| "OVERHANG"
		| "FLOATING"
		| "BRIDGE"
		| "BED_CONTACT"
		| "OUT_OF_BOUNDS"
		| "JOINT"
		| "THIN_WALL"
		| "CLEARANCE"
		| "TRAPPED_SUPPORT"
		| "INCOMPLETE"
		| "PROTECTED_FACE"
		| "INTERSECTION"
		| "DISCONNECTED";
	message: string;
	partId: string;
	severity: "warning" | "error" | "unknown" | "info";
	designPointMm?: Vec;
	printPointMm?: Vec;
	layerIndex?: number;
	areaMm2?: number;
	distanceMm?: number;
	axis?: "x" | "y";
};
export type PrintPose = {
	poseId: Direction;
	rotation: Rotation;
	translationMm: Vec;
	sizeMm: Vec;
	contactAreaMm2: number;
	firstAreaMm2: number;
	peakRiskAreaMm2: number;
	peakZMm: number | null;
	totalRiskAreaMm2: number;
	floatingRegions: number;
	bridgeCount: number;
	unverifiedBridges: number;
	firstRegions: number;
	centerOverBase: boolean | null;
	heightToBase: number | null;
	boundaryAreaMm2: number;
	steepAreaMm2: number;
	layers: number;
	findings: PrintFinding[];
	findingCount: number;
	incomplete: boolean;
	excluded: boolean;
};
export type PrintUnit = {
	partId: string;
	name: string;
	poses: PrintPose[];
	preferred: Direction | null;
	sampledWallMm: number | null;
	wallPointMm?: Vec;
};
export type PrintReport = {
	schemaVersion: 1;
	inspectorVersion: string;
	attempts?: Array<{
		attempt: number;
		geometryHash: string;
		goalsMet: boolean;
		peakMm2: number | null;
		totalMm2: number | null;
		advice?: string;
	}>;
	evidence: "geometry";
	runId: string;
	glbHash: string;
	sourceHash: string;
	geometryHash: string;
	profileHash: string;
	options: PrintOptions;
	verdict: "clear" | "warning" | "unknown" | "failed";
	blockers: string[];
	unverified: string[];
	findings: PrintFinding[];
	units: PrintUnit[];
	slice: {
		status: "notRun";
		supportGenerated: null;
		supportVolumeMm3: null;
		supportMassG: null;
		totalMassG: null;
		timeSeconds: null;
	};
};
export type PrintFile = {
	id: string;
	filename: string;
	sha256: string;
	bytes: number;
};
export type PrintSelection = {
	layoutId: string;
	poses: Direction[];
	files: PrintFile[];
};
export type PrintProgress = { completed: number; total: number };
export type PrintRun = {
	progress?: PrintProgress;
	runId: string;
	projectId: number;
	revision: number;
	status: "queued" | "running" | "completed" | "cancelled" | "failed";
	hash?: string;
	report?: PrintReport;
	error?: string;
	selections: PrintSelection[];
};
export const zeroUnavailable =
	"形状検査ではサポート材ゼロを確認できません。スライサーでの検証が必要です";
export function preferredPose(unit: PrintUnit) {
	return unit.poses.find((p) => p.poseId === unit.preferred);
}
export function printVerdict(
	report: PrintReport,
	poses = report.units.map(preferredPose),
): PrintReport["verdict"] {
	if (
		report.blockers.some((b) => b !== zeroUnavailable) ||
		poses.some((p) => p?.excluded)
	)
		return "failed";
	const findings = [
		...report.findings,
		...poses.flatMap((p) => p?.findings ?? []),
	];
	if (
		report.blockers.length ||
		report.options.objective === "requireZero" ||
		poses.some((p) => !p || p.incomplete) ||
		findings.some((f) => f.severity === "unknown") ||
		(report.units.length > 1 && report.options.unitMode === "undecided")
	)
		return "unknown";
	return findings.some((f) => f.severity !== "info") ? "warning" : "clear";
}
export function printScore(r: PrintReport) {
	const poses = r.units.map(preferredPose);
	const chosen = poses.flatMap((p) => (p ? [p] : []));
	const complete = poses.length === chosen.length;
	const peak = complete
		? Math.max(0, ...chosen.map((p) => p.peakRiskAreaMm2))
		: null;
	const total = complete
		? chosen.reduce((v, p) => v + p.totalRiskAreaMm2, 0)
		: null;
	const rank = [
		poses.length - chosen.length,
		r.findings.filter((f) => f.code === "TRAPPED_SUPPORT").length,
		chosen.reduce((n, p) => n + p.unverifiedBridges, 0),
		peak ?? Infinity,
		total ?? Infinity,
		-chosen.reduce((v, p) => v + p.contactAreaMm2, 0),
	];
	return { rank, peak, total };
}
export function compareScore(a: number[], b: number[]) {
	for (const [i, v] of a.entries()) {
		const d = v - (b[i] ?? 0);
		if (Math.abs(d) > 1e-7) return d;
	}
	return 0;
}
export function printSummary(report: PrintReport) {
	return {
		verdict: report.verdict,
		blockers: report.blockers,
		unverified: report.unverified,
		evidence: report.evidence,
		findings: report.findings.slice(0, 10),
		slice: report.slice,
		units: report.units.slice(0, 24).map((u) => ({
			partId: u.partId,
			name: u.name,
			sampledWallMm: u.sampledWallMm,
			preferred: u.preferred,
			poses: u.poses.map(
				({
					poseId,
					peakRiskAreaMm2,
					totalRiskAreaMm2,
					floatingRegions,
					contactAreaMm2,
					excluded,
					incomplete,
				}) => ({
					poseId,
					peakRiskAreaMm2,
					totalRiskAreaMm2,
					floatingRegions,
					contactAreaMm2,
					excluded,
					incomplete,
				}),
			),
			findings: (preferredPose(u) ?? u.poses[0])?.findings.slice(0, 5),
		})),
	};
}
