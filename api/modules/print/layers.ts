import type { CrossSection, ManifoldToplevel, Vec2 } from "manifold-3d";
import { Quaternion, Vector3 } from "three";
import type {
	Direction,
	PrintFinding,
	PrintOptions,
	PrintPose,
	Rotation,
} from "../../../shared/schemas/print";
import type { Vec } from "../../../shared/schemas/scene";
import { corners, designPoint, type Solid, transform } from "./formats";

const axes: Record<Exclude<Direction, "fixed">, Vec> = {
	"+Z": [0, 0, 1],
	"-Z": [0, 0, -1],
	"+X": [1, 0, 0],
	"-X": [-1, 0, 0],
	"+Y": [0, 1, 0],
	"-Y": [0, -1, 0],
};
export const poseRotation = (id: Exclude<Direction, "fixed">): Rotation =>
	id === "-Z"
		? [1, 0, 0, 0]
		: new Quaternion()
				.setFromUnitVectors(new Vector3(...axes[id]), new Vector3(0, 0, 1))
				.toArray();
const EPS = 1e-7;
const round = (v: number) => Math.round(v * 1e8) / 1e8;
export function createSolid(m: ManifoldToplevel, s: Solid) {
	const solid = new m.Manifold(
		new m.Mesh64({
			numProp: 3,
			vertProperties: new Float64Array(s.points.flat()),
			triVerts: new Uint32Array(s.faces.flat()),
		}),
	);
	if (
		solid.status() !== "NoError" ||
		solid.isEmpty() ||
		solid.volume() <= 0 ||
		solid.numTri() !== s.faces.length
	)
		throw Error("閉じた立体を確認できません");
	return solid;
}
// Test opposing landing strips across the unsupported region. A cantilever
// with only one landing must not be counted as a short bridge.
function bridge(
	region: CrossSection,
	prev: CrossSection,
	d: number,
	width: number,
) {
	const {
		min: [x, y],
		max: [x1, y1],
	} = region.bounds();
	const candidates: [number, "x" | "y", Vec2[], Vec2[]][] = [];
	for (const axis of ["x", "y"] as const) {
		const landing: Vec2[] = [],
			inside: Vec2[] = [];
		for (const t of [0.1, 0.5, 0.9]) {
			const a = x + t * (x1 - x),
				b = y + t * (y1 - y);
			inside.push(axis === "x" ? [(x + x1) / 2, b] : [a, (y + y1) / 2]);
			for (const pad of [d + width * 0.25, d + width]) {
				if (axis === "x") landing.push([x - pad, b], [x1 + pad, b]);
				else landing.push([a, y - pad], [a, y1 + pad]);
			}
		}
		candidates.push([
			(axis === "x" ? x1 - x : y1 - y) + 2 * d,
			axis,
			landing,
			inside,
		]);
	}
	for (const [distanceMm, axis, landing, inside] of candidates.sort(
		(a, b) => a[0] - b[0],
	)) {
		if (
			region.windingNumber(inside).every((v) => v === 1) &&
			prev.windingNumber(landing).every((v) => v === 1)
		)
			return { distanceMm: round(distanceMm), axis };
	}
}
function middle(region: CrossSection, z: number): Vec {
	const { min, max } = region.bounds();
	const center: Vec2 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
	// A bounding-box center can fall inside a hole or outside a concave patch.
	const hit = region.windingNumber([center])[0]
		? center
		: (region.toPolygons()[0]?.[0] ?? center);
	return [hit[0], hit[1], z];
}
export function inspectPose(
	m: ManifoldToplevel,
	s: Solid,
	partId: string,
	options: PrintOptions,
	poseId: Direction,
	rotation: Rotation,
) {
	const { profile: p } = options;
	const temporary = { rotation, translationMm: [0, 0, 0] as Vec };
	const points = s.points.map((v) => transform(v, temporary).map(round) as Vec);
	const transformed = { ...s, points };
	const shape = createSolid(m, transformed);
	try {
		const { min, max } = shape.boundingBox();
		const sizeMm: Vec = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
		const margin = p.marginMm;
		const translationMm: Vec = [
			(p.bedMm ? (p.bedMm[0] - sizeMm[0]) / 2 : margin) - min[0],
			(p.bedMm ? (p.bedMm[1] - sizeMm[1]) / 2 : margin) - min[1],
			-min[2],
		];
		const pose: PrintPose = {
			rotation,
			poseId,
			translationMm,
			sizeMm,
			contactAreaMm2: 0,
			firstAreaMm2: 0,
			peakRiskAreaMm2: 0,
			peakZMm: null,
			totalRiskAreaMm2: 0,
			steepAreaMm2: 0,
			floatingRegions: 0,
			bridgeCount: 0,
			unverifiedBridges: 0,
			firstRegions: 0,
			centerOverBase: null,
			heightToBase: null,
			boundaryAreaMm2: 0,
			layers: 0,
			findingCount: 0,
			findings: [],
			excluded: false,
			incomplete: false,
		};
		const findings = new Map<string, PrintFinding>();
		function add(f: Omit<PrintFinding, "partId">, location?: Vec) {
			const printPointMm = location
				? new Vector3(...location).add(new Vector3(...translationMm)).toArray()
				: undefined;
			const entry = {
				...f,
				partId,
				printPointMm,
				designPointMm: printPointMm
					? designPoint(printPointMm, pose)
					: undefined,
			};
			if (f.severity === "error") pose.excluded = true;
			pose.findingCount++;
			const key = f.code + f.severity;
			const before = findings.get(key);
			if (!before) findings.set(key, entry);
			else if (
				(f.areaMm2 ?? 0) >
				(findings.get(`${key}-peak`)?.areaMm2 ?? before.areaMm2 ?? 0)
			)
				findings.set(`${key}-peak`, entry);
			if (pose.findings.length < 12) pose.findings.push(entry);
		}
		if (
			p.bedMm &&
			sizeMm.some(
				(v, i) => v + (i < 2 ? 2 * margin : 0) > (p.bedMm?.[i] ?? 0) + EPS,
			)
		)
			add({
				code: "OUT_OF_BOUNDS",
				message: "造形範囲を超えます",
				severity: "error",
			});
		const q = new Quaternion(...rotation).normalize();
		for (const f of options.protectedFaces.filter(
			(f) => f.part === partId || f.part === s.name,
		)) {
			const v = new Vector3(...f.pointMm).applyQuaternion(q);
			const n = new Vector3(...f.normal).applyQuaternion(q);
			if (Math.abs(v.z - min[2]) < 0.001 && n.z < -0.999)
				add(
					{
						code: "PROTECTED_FACE",
						severity: "error",
						message: "保護面が印刷台に触れます",
					},
					v.toArray(),
				);
		}
		const threshold = Math.cos((p.minSlopeDeg * Math.PI) / 180);
		const center = new Vector3();
		let volume = 0;
		for (const f of s.faces) {
			const [a, b, c] = corners(transformed, f).map(
				(v) => new Vector3(...v),
			) as [Vector3, Vector3, Vector3];
			const normal = new Vector3()
				.subVectors(b, a)
				.cross(new Vector3().subVectors(c, a));
			const weight = a.dot(normal);
			center.addScaledVector(new Vector3().add(a).add(b).add(c), weight);
			volume += weight;
			const area = normal.length() / 2;
			if (area === 0) throw Error("面積がゼロの三角形があります");
			if (Math.max(a.z, b.z, c.z) - min[2] < EPS)
				pose.contactAreaMm2 += Math.abs(normal.z) / 2;
			else {
				const downward = -normal.normalize().z;
				if (downward > threshold + EPS) pose.steepAreaMm2 += area;
				else if (downward > 0 && Math.abs(downward - threshold) <= EPS)
					pose.boundaryAreaMm2 += area;
			}
		}
		center.multiplyScalar(1 / (4 * volume));
		if (pose.contactAreaMm2 <= EPS)
			add({
				code: "BED_CONTACT",
				severity: "error",
				message: "印刷台と面で接しません",
			});
		const first = p.firstLayerMm ?? p.layerMm;
		const layerCount =
			1 + Math.max(0, Math.ceil((sizeMm[2] - first - EPS) / p.layerMm));
		if (layerCount > 6000 || layerCount * s.faces.length > 30_000_000) {
			pose.incomplete = true;
			add({
				code: "INCOMPLETE",
				severity: "unknown",
				message: "層の計算量上限を超えました",
			});
		} else {
			let previous: CrossSection | undefined;
			let prevZ = 0;
			let anchored: CrossSection | undefined;
			const levels = [...new Set(points.map((v) => v[2] - min[2]))].sort(
				(a, b) => a - b,
			);
			let level = 0,
				supplemental = 0;
			const bed = shape.slice(min[2]);
			try {
				for (let layer = 0; layer < layerCount; layer++) {
					const bottom = layer === 0 ? 0 : first + (layer - 1) * p.layerMm;
					const z =
						bottom +
						Math.min(sizeMm[2] - bottom, layer === 0 ? first : p.layerMm) / 2;
					const current = shape.slice(min[2] + z);
					const owned: CrossSection[] = [];
					const own = (x: CrossSection) => {
						owned.push(x);
						return x;
					};
					const components = current.decompose();
					owned.push(...components);
					pose.layers++;
					try {
						// If a ledge starts and ends between two layer samples it
						// may entirely disappear. Compare each unsampled interval
						// against the union of the two neighboring cross sections.
						let envelope: CrossSection | undefined;
						while (
							level + 1 < levels.length &&
							(levels[level + 1] ?? Infinity) < z - EPS
						) {
							const lo = levels[level] ?? 0,
								hi = levels[level + 1] ?? 0;
							level++;
							if (lo < prevZ + EPS || hi - lo <= EPS) continue;
							if (
								++supplemental > 256 ||
								supplemental * s.faces.length > 2_000_000
							) {
								pose.incomplete = true;
								level = levels.length;
								add({
									code: "INCOMPLETE",
									severity: "unknown",
									message: "層間の追加断面が計算量上限を超えました",
								});
								break;
							}
							envelope ??= own((previous ?? bed).add(current));
							const probe = (lo + hi) / 2;
							const missing = own(
								own(shape.slice(min[2] + probe)).subtract(envelope),
							);
							if (missing.area() > EPS) {
								add(
									{
										code: "THIN_WALL",
										severity: "unknown",
										areaMm2: missing.area(),
										distanceMm: hi - lo,
										message:
											"層の中央を通らない細部があります。積層ピッチを確認してください",
									},
									middle(missing, probe),
								);
							}
						}
						const supported: CrossSection[] = [];
						if (!previous) {
							pose.firstAreaMm2 = current.area();
							pose.firstRegions = components.length;
							if (!current.isEmpty()) {
								const bounds = current.bounds();
								const width = Math.min(
									bounds.max[0] - bounds.min[0],
									bounds.max[1] - bounds.min[1],
								);
								pose.heightToBase = width > EPS ? sizeMm[2] / width : null;
								pose.centerOverBase = !!current.windingNumber([
									[center.x, center.y],
								])[0];
							}
							if (
								pose.firstAreaMm2 < p.lineWidthMm ** 2 * 4 ||
								components.length > 1 ||
								!pose.centerOverBase ||
								(pose.heightToBase ?? 0) > 8
							)
								add({
									code: "BED_CONTACT",
									severity: "warning",
									message:
										"初層の広さ・分離、細長さ、重心位置を確認してください",
								});
						}
						for (const region of components) {
							if (own(region.intersect(anchored ?? bed)).area() > 0)
								supported.push(region);
							else {
								pose.floatingRegions++;
								add(
									{
										code: "FLOATING",
										severity: "error",
										layerIndex: layer,
										areaMm2: region.area(),
										message: "印刷台へつながる下層がありません",
									},
									middle(region, z),
								);
							}
						}
						if (previous && anchored) {
							const d =
								p.minSlopeDeg === 90
									? 0
									: (z - prevZ) / Math.tan((p.minSlopeDeg * Math.PI) / 180);
							const enlarged = d ? own(anchored.offset(d, "Round")) : anchored;
							const extra = own(current.subtract(enlarged));
							const area = extra.area();
							if (area > pose.peakRiskAreaMm2) {
								pose.peakRiskAreaMm2 = area;
								pose.peakZMm = z;
							}
							pose.totalRiskAreaMm2 += area;
							if (!extra.isEmpty()) {
								const risks = extra.decompose();
								owned.push(...risks);
								for (const region of risks) {
									const span = bridge(region, anchored, d, p.lineWidthMm);
									const areaMm2 = region.area();
									if (span) pose.bridgeCount++;
									if (
										span &&
										(p.bridgeMm === undefined || span.distanceMm > p.bridgeMm)
									)
										pose.unverifiedBridges++;
									add(
										span
											? {
													code: "BRIDGE",
													...span,
													areaMm2,
													layerIndex: layer,
													severity:
														p.bridgeMm === undefined
															? "unknown"
															: span.distanceMm <= p.bridgeMm
																? "info"
																: "warning",
													message:
														p.bridgeMm === undefined
															? "橋渡しの許容距離が未設定"
															: span.distanceMm <= p.bridgeMm
																? "設定距離以内の橋渡し候補"
																: "橋渡しの設定距離を超えます",
												}
											: {
													code: "OVERHANG",
													layerIndex: layer,
													areaMm2,
													severity: "warning",
													message: "直下の層から張り出しています",
												},
										middle(region, z),
									);
								}
							}
						}
						const next =
							supported.length === components.length
								? current
								: supported.length
									? m.CrossSection.union(supported)
									: new m.CrossSection([]);
						if (anchored && anchored !== previous) anchored.delete();
						previous?.delete();
						previous = current;
						anchored = next;
						prevZ = z;
					} finally {
						for (const v of owned) v.delete();
						if (previous !== current) current.delete();
					}
				}
			} finally {
				bed.delete();
				if (anchored && anchored !== previous) anchored.delete();
				previous?.delete();
			}
		}
		if (pose.layers && !pose.firstAreaMm2)
			add({
				code: "BED_CONTACT",
				severity: "error",
				message: "初層中央に断面がありません",
			});
		if (sizeMm[2] + EPS < first) {
			pose.incomplete = true;
			add({
				code: "INCOMPLETE",
				severity: "unknown",
				message: "形状が初層より薄いため積層条件を確認してください",
			});
		}
		pose.findings = [...new Set([...findings.values(), ...pose.findings])];
		return pose;
	} finally {
		shape.delete();
	}
}
