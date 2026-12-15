import load, { type Manifold } from "manifold-3d";
import { Triangle, Vector3 } from "three";
import {
	compareScore,
	directions,
	type PrintOptions,
	type PrintPose,
	type PrintProgress,
	type PrintReport,
	printVerdict,
	zeroUnavailable,
} from "../../../shared/schemas/print";
import type { Vec } from "../../../shared/schemas/scene";
import { corners, type Solid, sha, verifiedGeometry } from "./formats";
import { createSolid, inspectPose, poseRotation } from "./layers";

export type InspectInput = {
	runId: string;
	partIds: Record<string, string>;
	options: PrintOptions;
	sourceHash: string;
	glb: Uint8Array;
	model: Uint8Array;
	tolerance: number;
};
function compare(a: PrintPose, b: PrintPose) {
	const metrics = (p: PrintPose) => [
		p.unverifiedBridges,
		p.peakRiskAreaMm2,
		p.totalRiskAreaMm2,
		-p.contactAreaMm2,
	];
	return compareScore(metrics(a), metrics(b));
}
// A Manifold component can include interior shells. Group triangles by
// vertex connectivity and integrate signed volumes around a local origin.
function shellVolumes(s: Solid) {
	const parents = s.points.map((_, i) => i);
	function root(i: number): number {
		let p = parents[i] ?? i;
		while (parents[p] !== p) {
			const next = parents[p] ?? p;
			parents[p] = parents[next] ?? next;
			p = next;
		}
		parents[i] = p;
		return p;
	}
	for (const [a, b, c] of s.faces) {
		const id = root(a);
		parents[root(b)] = id;
		parents[root(c)] = id;
	}
	const volumes = new Map<number, number>();
	for (const f of s.faces) {
		const id = root(f[0]);
		const origin = new Vector3().fromArray(s.points[id] ?? []);
		const [u, v, w] = corners(s, f);
		const a = new Vector3(...u).sub(origin),
			b = new Vector3(...v).sub(origin),
			c = new Vector3(...w).sub(origin);
		volumes.set(id, (volumes.get(id) ?? 0) + a.dot(b.cross(c)) / 6);
	}
	return [...volumes.values()];
}
function samples(
	shape: Manifold,
	s: Solid,
	partId: string,
	report: PrintReport,
) {
	const result = report.findings;
	const { min, max } = shape.boundingBox();
	const reach = new Vector3(...max).distanceTo(new Vector3(...min)) + 1;
	const step = Math.ceil(s.faces.length / 256);
	let wall = Infinity,
		at: Vec | undefined;
	const tests: Vec[] = [];
	// Check both sides of each face for ordinary models. Ray tests for
	// thickness alone remain sampled independently of this consistency test.
	const stride = Math.ceil(s.faces.length / 50000);
	for (let i = 0; i < s.faces.length; i += stride) {
		const face = s.faces[i];
		if (!face) continue;
		const [a, b, c] = corners(s, face);
		const triangle = new Triangle(
			new Vector3(...a),
			new Vector3(...b),
			new Vector3(...c),
		);
		const n = triangle.getNormal(new Vector3());
		const center = triangle.getMidpoint(new Vector3());
		const start = center.clone().addScaledVector(n, -1e-6).toArray();
		tests.push(start, center.clone().addScaledVector(n, 1e-6).toArray());
		if (i % step !== 0) continue;
		const hit = shape
			.rayCast(start, center.clone().addScaledVector(n, -reach).toArray())
			.find((h) => h.crossing === -1);
		if (!hit) continue;
		const d = center.distanceTo(new Vector3(...hit.position));
		if (d < wall) {
			wall = d;
			at = center.toArray();
		}
	}
	if (stride > 1)
		result.push({
			partId,
			code: "INCOMPLETE",
			severity: "unknown",
			message: "面数が多いため面の内外を抜き取り検査しました",
		});
	if (shape.windingNumber(tests).some((v, i) => v !== (i % 2 ? 0 : 1))) {
		report.blockers.push(`${s.name} の面の内外を確認できません`);
		result.push({
			partId,
			code: "INTERSECTION",
			severity: "unknown",
			message: "面の内外が不整合です。交差または極薄部を確認してください",
		});
	}
	if (!Number.isFinite(wall)) {
		result.push({
			partId,
			code: "INCOMPLETE",
			severity: "unknown",
			message: "肉厚を測れません",
		});
		return { sampledWallMm: null };
	}
	const limit =
		report.options.profile.minWallMm ?? report.options.profile.lineWidthMm;
	if (wall + 1e-6 < limit)
		result.push({
			partId,
			code: "THIN_WALL",
			severity: "warning",
			distanceMm: wall,
			designPointMm: at,
			message: `観測した肉厚が ${limit} mm 未満です`,
		});
	return { sampledWallMm: wall, wallPointMm: at };
}
function joints(
	shapes: Manifold[],
	parts: Solid[],
	ids: Record<string, string>,
	report: PrintReport,
) {
	const clearance =
		report.options.profile.clearanceMm ?? report.options.profile.lineWidthMm;
	for (const [i, a] of shapes.entries())
		for (const [j, b] of shapes.entries()) {
			if (i >= j) continue;
			const name = parts[i]?.name ?? "",
				other = parts[j]?.name ?? "";
			const partId = ids[name] ?? name;
			const distanceMm = a.minGap(b, clearance + 0.001);
			const pair = `${name} と ${other}`;
			if (distanceMm > 0.000001) {
				if (distanceMm < clearance - 0.000001)
					report.findings.push({
						partId,
						code: "CLEARANCE",
						severity: "warning",
						distanceMm,
						message: `${pair} の最短距離が ${clearance} mm 未満です`,
					});
				continue;
			}
			const combined = a.add(b);
			try {
				if (combined.status() !== "NoError") {
					report.findings.push({
						partId,
						code: "INCOMPLETE",
						severity: "unknown",
						message: `${pair} の接合を確認できません`,
					});
					continue;
				}
				const areaMm2 = Math.max(
					0,
					(a.surfaceArea() + b.surfaceArea() - combined.surfaceArea()) / 2,
				);
				const overlap = a.volume() + b.volume() - combined.volume();
				if (overlap > 1e-6)
					report.findings.push({
						partId,
						code: "INTERSECTION",
						severity: "warning",
						message: `${pair} の組み立て位置が干渉します`,
					});
				else
					report.findings.push({
						partId,
						code: "JOINT",
						severity: areaMm2 < 1e-6 ? "warning" : "info",
						areaMm2,
						distanceMm,
						message:
							areaMm2 < 1e-6
								? `${pair} は点か辺でのみ接触しています。接合面を設けてください`
								: `${pair} は面接触です。固定方法は未確認です`,
					});
			} finally {
				combined.delete();
			}
		}
}
export async function inspect(
	input: InspectInput,
	progress?: (value: PrintProgress) => void,
): Promise<PrintReport> {
	const { options, partIds } = input;
	const parts = verifiedGeometry(input.glb, input.model, input.tolerance);
	if (parts.length > 64 || parts.length !== Object.keys(partIds).length)
		throw Error("印刷検査は 1〜64 部品に対応します");
	const m = await load();
	m.setup();
	const report: PrintReport = {
		schemaVersion: 1,
		inspectorVersion: "fdm-1",
		evidence: "geometry",
		runId: input.runId,
		sourceHash: input.sourceHash,
		glbHash: sha(input.glb),
		geometryHash: sha(JSON.stringify(parts)),
		options,
		profileHash: sha(JSON.stringify(options.profile)),
		verdict: "clear",
		findings: [],
		units: [],
		blockers: [],
		unverified: [
			"スライサーのサポート生成量・印刷時間",
			"実機での強度・定着・仕上がり",
			"測定点以外の最小肉厚",
		],
		slice: {
			status: "notRun",
			supportGenerated: null,
			supportVolumeMm3: null,
			supportMassG: null,
			totalMassG: null,
			timeSeconds: null,
		},
	};
	if (!options.profile.bedMm) report.unverified.push("プリンターの造形範囲");
	if (!options.profile.bridgeMm) report.unverified.push("橋渡しできる距離");
	if (options.objective === "requireZero")
		report.blockers.push(zeroUnavailable);
	if (parts.length > 1) {
		report.unverified.push("固定方法・組み立て経路・はめ合い");
		if (options.unitMode === "single")
			report.blockers.push(
				"一体指定です。接合部を含む一つの閉じた立体を作成してください",
			);
		if (options.unitMode === "undecided")
			report.unverified.push("一体か部品別か未決定。部品別の仮比較です");
	}
	const shapes = parts.map((s) => createSolid(m, s));
	try {
		const o = options.orientation;
		const refs = [
			...options.protectedFaces.map((f) => f.part),
			...Object.keys(o.mode === "fixed" ? (o.byPart ?? {}) : {}),
		];
		if (
			refs.some(
				(ref) => !parts.some((s) => s.name === ref || partIds[s.name] === ref),
			)
		)
			report.blockers.push("印刷条件の対象部品がありません");
		for (const [i, s] of parts.entries()) {
			const shape = shapes[i],
				partId = partIds[s.name];
			if (!shape || !partId) throw Error("部品 ID が一致しません");
			const volumes = shellVolumes(s);
			if (volumes.some((v) => v < 0))
				report.findings.push({
					partId,
					code: "TRAPPED_SUPPORT",
					severity: "warning",
					message: "閉じた内部空間があります。内部のサポート材を取り出せません",
				});
			if (volumes.filter((v) => v > 0).length !== 1) {
				report.findings.push({
					partId,
					code: "DISCONNECTED",
					severity: "error",
					message: "離れた立体があります。印刷単位を分けてください",
				});
				report.blockers.push(`${s.name} が一体につながっていません`);
			}
			for (const face of options.protectedFaces.filter(
				(f) => f.part === partId || f.part === s.name,
			)) {
				const pt = new Vector3(...face.pointMm),
					normal = new Vector3(...face.normal);
				const hits = shape.rayCast(
					pt.clone().addScaledVector(normal, 0.001).toArray(),
					pt.clone().addScaledVector(normal, -0.001).toArray(),
				);
				if (
					hits.length !== 1 ||
					!hits[0] ||
					normal.dot(new Vector3(...hits[0].normal)) < 0.999
				)
					report.blockers.push(`${s.name} の保護面を確認できません`);
			}
			const wall = samples(shape, s, partId, report);
			const poses: PrintPose[] = [];
			const count = o.mode === "fixed" ? 1 : 6;
			for (const id of directions) {
				if (o.mode === "fixed") {
					if (id !== "fixed") continue;
					poses.push(
						inspectPose(
							m,
							s,
							partId,
							options,
							id,
							o.byPart?.[partId] ?? o.byPart?.[s.name] ?? o.rotation,
						),
					);
				} else {
					if (id === "fixed") continue;
					poses.push(inspectPose(m, s, partId, options, id, poseRotation(id)));
				}
				progress?.({
					completed: i * count + poses.length,
					total: parts.length * count,
				});
			}
			const preferred =
				poses.filter((x) => !x.excluded && !x.incomplete).sort(compare)[0]
					?.poseId ?? null;
			if (
				!preferred &&
				options.protectedFaces.some(
					(f) => f.part === partId || f.part === s.name,
				)
			)
				report.blockers.push(
					`${s.name} の保護条件を満たす配置を確認できません`,
				);
			report.units.push({
				partId,
				name: s.name,
				poses,
				preferred,
				...wall,
			});
		}
		joints(shapes, parts, partIds, report);
		report.verdict = printVerdict(report);
		return report;
	} finally {
		for (const shape of shapes) shape.delete();
	}
}
