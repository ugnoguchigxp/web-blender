import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { dependencies } from "../../../package.json";
import {
	type Checks,
	type Report,
	sourceText,
} from "../../../shared/schemas/scene";
import { StudioError } from "./document";
import { readText } from "./io";

const cli = join(
	import.meta.dir,
	"../../../node_modules/sculta-3d/bin/sculta.mjs",
);
export const engine = `sculta-3d@${dependencies["sculta-3d"]}`;
const triple = z.tuple([z.number(), z.number(), z.number()]);
const observation = z.object({
	ok: z.literal(true),
	text: z.string(),
	warnings: z.array(z.string()),
	parts: z.record(
		z.string().regex(/^[a-zA-Z]\w{0,63}$/),
		z.object({
			size: triple,
			bbox_min: triple,
			bbox_max: triple,
			volume: z.number().positive(),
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

type Slope = Extract<Checks[number], { kind: "slope" }>;
// v0.4.6 exposes section geometry only in its text report, rounded to 0.001.
// Use only the final injected pairs, never an earlier query on stale geometry.
function sectionCenter(line: string, part: string, z: number, axis: "x" | "y") {
	const m =
		/^section\((\w+), z=(-?[\d.]+)\): loops=1 .* xy=\[(-?[\d.]+),(-?[\d.]+)\]\.\.\[(-?[\d.]+),(-?[\d.]+)\]/.exec(
			line,
		);
	if (!m || m[1] !== part || Math.abs(Number(m[2]) - z) > 0.00051) return null;
	const i = axis === "x" ? 3 : 4;
	const value = (Number(m[i]) + Number(m[i + 2])) / 2;
	return Number.isFinite(value) ? value : null;
}
function slope(op: Slope, lines: string[]) {
	const [lo, hi] = op.zMm;
	// The text report cannot distinguish heights below one resolution unit.
	if (hi - lo < 0.001) return null;
	const a = sectionCenter(lines[0] ?? "", op.part, lo, op.axis);
	const b = sectionCenter(lines[1] ?? "", op.part, hi, op.axis);
	if (a === null || b === null) return null;
	return (Math.atan2(b - a, hi - lo) * 180) / Math.PI;
}
function inspect(raw: unknown, checks: Checks): Report {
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
	} = parsed.data;
	const header = text.split("\n")[0] ?? "";
	if (!/\bunit=mm\b/.test(header))
		throw new StudioError('シーンの単位は units("mm") にしてください');
	if (/\binsts=[1-9]/.test(header))
		throw new StudioError(
			"共有編集では inst() を使わず各部品に名前を付けてください",
		);
	const names = Object.keys(parts);
	if (!names.length) throw new StudioError("名前の付いた部品が必要です");
	if (findings.some((f) => f.severity === "error"))
		throw new StudioError("形状にエラーがあります", 422, findings);
	const queries = text
		.split("\n")
		.filter((l) => l.startsWith("query: "))
		.map((l) => l.slice(7));
	const touching = new Set(
		contacts
			.filter((c) => c.kind === "FlushContact")
			.flatMap((c) => [c.a, c.b]),
	);
	const isolated =
		names.length > 1 ? names.filter((n) => !touching.has(n)) : [];
	let index =
		queries.length - 2 * checks.filter((c) => c.kind === "slope").length;
	const results = checks.map((expected) => {
		if (expected.kind === "contact") {
			const { a, b } = expected;
			const actual =
				contacts.find(
					(c) => (c.a === a && c.b === b) || (c.a === b && c.b === a),
				)?.kind ?? null;
			return { expected, actual, passed: actual === "FlushContact" };
		}
		if (expected.kind === "size") {
			const actual = parts[expected.part]?.size ?? null;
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
		const actual = Object.hasOwn(parts, expected.part)
			? slope(expected, queries.slice(index, index + 2))
			: null;
		index += 2;
		return {
			expected,
			actual,
			passed:
				actual !== null &&
				Math.abs(actual - expected.degrees) <= expected.toleranceDeg,
		};
	});
	const report = {
		parts,
		warnings,
		contacts,
		findings,
		queries,
		isolated,
		checks: results,
	};
	if (results.some((r) => !r.passed))
		throw new StudioError("指定した条件を満たしていません", 422, report);
	return report;
}

async function artifact(path: string) {
	const size = (await stat(path)).size;
	if (size <= 0 || size > 16 * 1024 * 1024)
		throw new StudioError("出力サイズが範囲外です");
	return readFile(path);
}

export async function evaluate(source: string, checks: Checks = []) {
	sourceText.parse(source);
	const probes = checks.flatMap((c) =>
		c.kind === "slope" ? c.zMm.map((z) => `section(${c.part}, ${z})`) : [],
	);
	const dir = await mkdtemp(join(tmpdir(), "wb-eval-"));
	try {
		const glb = join(dir, "scene.glb"),
			png = join(dir, "quad.png");
		const proc = Bun.spawn(
			[
				process.execPath,
				cli,
				"eval",
				"--unit",
				"mm",
				"--strict",
				"--scene",
				"--json",
				"--critique",
				"--out",
				glb,
				"--render",
				png,
				"--size",
				"768",
				"-",
			],
			{
				cwd: dir,
				stdin: Buffer.from([source, ...probes].join("\n")),
				stdout: "pipe",
				stderr: "pipe",
				timeout: 30_000,
				env: {},
			},
		);
		const oversize = new StudioError("エンジンの診断出力が上限を超えました");
		const [out, err, status] = await Promise.all([
			readText(proc.stdout, 4 * 1024 * 1024, oversize),
			readText(proc.stderr, 256 * 1024, oversize),
			proc.exited,
		]).catch(async (error) => {
			proc.kill();
			await proc.exited;
			throw error;
		});
		if (proc.signalCode)
			throw new StudioError("エンジンの処理が中断されました");
		let raw: { ok?: boolean; error?: string };
		try {
			raw = JSON.parse(out);
		} catch {
			throw new StudioError(
				err.slice(0, 300) || "エンジンからの応答が不正です",
			);
		}
		if (status !== 0 || !raw?.ok)
			throw new StudioError(
				String(raw?.error ?? "形状を生成できません").slice(0, 500),
			);
		const report = inspect(raw, checks);
		return {
			engine,
			source,
			sourceHash: new Bun.CryptoHasher("sha256").update(source).digest("hex"),
			report,
			glb: await artifact(glb),
			png: await artifact(png),
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
