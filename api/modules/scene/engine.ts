import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { dependencies } from "../../../package.json";
import {
	type Checks,
	type GeometryChange,
	type Report,
	sourceText,
} from "../../../shared/schemas/scene";
import { StudioError } from "./document";
import { createEngineProcesses, type EngineProcesses } from "./engine-process";
import { readSlope, sectionRequests } from "./measurements";
import { meshes, type PartMesh } from "./mesh";
import { glbProbe, measureInterior } from "./probe";

export const engine = `sculta-3d@${dependencies["sculta-3d"]}`;
const triple = z.tuple([z.number(), z.number(), z.number()]);
const observation = z.object({
	ok: z.literal(true),
	text: z.string(),
	warnings: z.array(z.string()),
	executionQueries: z.array(z.string()),
	sections: z.array(
		z.object({
			part: z.string(),
			zMm: z.number(),
			loops: z.int().nonnegative().nullable(),
			text: z.string().nullable(),
		}),
	),
	parts: z.record(
		z.string().regex(/^[a-zA-Z]\w{0,63}$/),
		z.object({
			size: triple,
			bbox_min: triple,
			bbox_max: triple,
			volume: z.number().positive(),
			surface_area: z.number().nonnegative().optional(),
			tris: z.number().positive(),
			watertight: z.literal(true),
			non_manifold_edges: z.literal(0),
			boundary_edges: z.literal(0),
			components: z.number(),
		}),
	),
	lint: z.object({
		contacts: z.array(
			z.object({
				a: z.string(),
				b: z.string(),
				kind: z.string(),
				min_distance: z.number(),
			}),
		),
		findings: z.array(
			z.object({
				severity: z.string(),
				code: z.string(),
				message: z.string(),
				part: z.string().optional(),
			}),
		),
	}),
});

function inspect(raw: unknown, allowEmpty: boolean): Report {
	const parsed = observation.safeParse(raw);
	if (!parsed.success)
		throw new StudioError(
			"形状検査の出力が不正です",
			422,
			parsed.error.issues.slice(0, 3),
		);
	const {
		parts,
		lint: { contacts, findings },
		text,
		warnings,
		executionQueries,
		sections,
	} = parsed.data;
	const header = text.split("\n")[0] ?? "";
	if (!/\bunit=mm\b/.test(header))
		throw new StudioError('シーンの単位は units("mm") にしてください');
	if (/\binsts=[1-9]/.test(header))
		throw new StudioError(
			"共有編集では inst() を使わず各部品に名前を付けてください",
		);
	const names = Object.keys(parts);
	if (!names.length && !allowEmpty)
		throw new StudioError("名前の付いた部品が必要です");
	if (findings.some((f) => f.severity === "error"))
		throw new StudioError("形状にエラーがあります", 422, findings);
	const touching = new Set(
		contacts
			.filter((c) => c.kind === "FlushContact")
			.flatMap((c) => [c.a, c.b]),
	);
	return {
		parts,
		warnings,
		contacts,
		findings,
		executionQueries,
		sections,
		queries: sections.flatMap((section) =>
			section.text ? [section.text] : [],
		),
		isolated:
			names.length > 1 ? names.filter((name) => !touching.has(name)) : [],
		checks: [],
	};
}

async function measure(
	report: Report,
	checks: Checks,
	glb: Buffer,
): Promise<Report["checks"]> {
	const { parts, contacts, sections = [] } = report;
	const probe =
		checks.some((c) => c.kind === "hole" || c.kind === "tray") &&
		Object.keys(parts).length
			? await glbProbe(glb)
			: undefined;
	return checks.map((expected) => {
		if (expected.kind === "contact") {
			const { a, b } = expected;
			const actual =
				contacts.find(
					(c) => (c.a === a && c.b === b) || (c.a === b && c.b === a),
				)?.kind ?? null;
			return { expected, actual, passed: actual === "FlushContact" };
		}
		if (expected.kind === "hole" || expected.kind === "tray")
			return measureInterior(probe, expected, parts[expected.part]);
		if (expected.kind === "span") {
			const actual =
				parts[expected.part]?.size?.["xyz".indexOf(expected.axis)] ?? null;
			return {
				expected,
				actual,
				passed:
					actual !== null &&
					Math.abs(actual - expected.mm) <= expected.toleranceMm,
			};
		}
		if (expected.kind === "size" || expected.kind === "bottom") {
			const actual = Object.hasOwn(parts, expected.part)
				? (parts[expected.part]?.[
						expected.kind === "size" ? "size" : "bottomCenter"
					] ?? null)
				: null;
			return {
				expected,
				actual,
				passed:
					actual !== null &&
					([0, 1, 2] as const).every(
						(i) => Math.abs(actual[i] - expected.mm[i]) <= expected.toleranceMm,
					),
			};
		}
		if (expected.kind === "section") {
			const actual =
				sections.find((s) => s.part === expected.part && s.zMm === expected.zMm)
					?.loops ?? null;
			return { expected, actual, passed: actual === expected.loops };
		}
		const actual = readSlope(expected, sections);
		return {
			expected,
			actual,
			passed:
				actual !== null &&
				Math.abs(actual - expected.degrees) <= expected.toleranceDeg,
		};
	});
}
function explainCheck(check: Report["checks"][number]) {
	const { expected, actual, passed } = check;
	if (passed) return check;
	if (expected.kind === "contact")
		return { ...check, hint: "接触面の位置、隙間、重なりを確認してください" };
	if (actual === null)
		return {
			...check,
			hint: "計測不能です。部品と、測定位置が形状の内側にあるか確認してください",
		};
	const delta = (a: number, b: number) => Number((a - b).toFixed(5));
	if (expected.kind === "span" && typeof actual === "number")
		return { ...check, deviation: delta(actual, expected.mm) };
	if (
		typeof actual === "number" &&
		(expected.kind === "section" || expected.kind === "slope")
	)
		return {
			...check,
			deviation: delta(
				actual,
				expected.kind === "section" ? expected.loops : expected.degrees,
			),
		};
	if (Array.isArray(actual)) {
		const deviation = actual.map((n, i) => {
			switch (expected.kind) {
				case "tray":
					return delta(n, i === 0 ? expected.bottomMm : expected.wallMm);
				case "hole":
					return delta(n, expected.diameterMm);
				case "bottom":
				case "size":
					return delta(n, expected.mm[i] ?? 0);
				default:
					throw new StudioError("計測値の形式が一致しません");
			}
		});
		return { ...check, deviation };
	}
	return check;
}
export function requireChecks(report: Report) {
	if (report.checks.some((result) => !result.passed))
		throw new StudioError("指定した条件を満たしていません", 422, report);
}

async function artifact(path: string) {
	const size = (await stat(path)).size;
	if (size <= 0 || size > 16 * 1024 * 1024)
		throw new StudioError("出力サイズが範囲外です");
	return readFile(path);
}

export async function exportModel(
	source: string,
	format: "obj" | "3mf" | "stl" | "step",
	processes?: EngineProcesses,
	signal?: AbortSignal,
) {
	sourceText.parse(source);
	const dir = await mkdtemp(join(tmpdir(), "wb-export-"));
	try {
		const pool = processes ?? createEngineProcesses();
		const path = join(dir, `export.${format}`);
		const result = await pool
			.run(
				{
					source,
					steps: [],
					requested: [],
					allowEmpty: false,
					glb: "",
					png: "",
					exportFile: { path, format },
				},
				signal,
			)
			.finally(() => (processes ? undefined : pool.close()));
		if (JSON.parse(result).ok !== true)
			throw new StudioError("この版を書き出せません", 422);
		return await artifact(path);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
export async function evaluate(
	source: string,
	checks: Checks = [],
	options: {
		steps?: GeometryChange[];
		enforceChecks?: boolean;
		allowEmpty?: boolean;
		onMeasure?: () => Promise<void>;
		signal?: AbortSignal;
		processes?: EngineProcesses;
	} = {},
) {
	sourceText.parse(source);
	options.signal?.throwIfAborted();
	const dir = await mkdtemp(join(tmpdir(), "wb-eval-"));
	try {
		const glb = join(dir, "scene.glb"),
			png = join(dir, "quad.png");
		const pool = options.processes ?? createEngineProcesses();
		const out = await pool
			.run(
				{
					glb,
					png,
					source,
					steps: options.steps ?? [],
					requested: sectionRequests(checks),
					allowEmpty: options.allowEmpty === true,
				},
				options.signal,
			)
			.finally(() => (options.processes ? undefined : pool.close()));
		let raw: {
			ok?: boolean;
			error?: string;
			source: string;
			label?: string;
			focus?: string;
		};
		try {
			raw = JSON.parse(out);
		} catch {
			throw new StudioError("エンジンからの応答が不正です");
		}
		if (!raw?.ok)
			throw new StudioError(
				String(raw?.error ?? "形状を生成できません").slice(0, 500),
			);

		await options.onMeasure?.();
		const report = inspect(raw, options.allowEmpty === true);

		const glbBytes = await artifact(glb);
		const partMeshes = Object.keys(report.parts).length
			? meshes(glbBytes)
			: new Map<string, PartMesh>();
		for (const [name, part] of Object.entries(report.parts)) {
			const mesh = partMeshes.get(name);
			if (!mesh)
				throw new StudioError("出力に部品が見つかりません", 422, {
					part: name,
				});
			part.bottomCenter = mesh.bottomCenter;
		}
		report.checks = (await measure(report, checks, glbBytes)).map(explainCheck);
		if (options.enforceChecks !== false) requireChecks(report);
		return {
			engine,
			source: raw.source,
			sourceHash: new Bun.CryptoHasher("sha256")
				.update(raw.source)
				.digest("hex"),
			report,
			glb: glbBytes,
			png: await artifact(png),
			partMeshes,
			label: raw.label,
			focus: raw.focus,
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
