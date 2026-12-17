import { Matrix4, Vector3 } from "three";
import { type editRig, type Primitive, required } from "./glb";
import { handSurface } from "./hand";
export function handFrame(fitted: boolean) {
	const scale = fitted ? 6.4 : 5;
	return new Matrix4()
		.makeTranslation(333, fitted ? 46 : 86, 1366)
		.multiply(new Matrix4().makeRotationZ((31 * Math.PI) / 180))
		.scale(new Vector3(scale, scale, scale));
}

// Power-of-two steps compress well and keep the hand coordinates within
// half a micrometre. Directions are unit vectors to within 0.00006.
function packed(values: number[], bits: number) {
	const scale = 2 ** bits;
	return Float32Array.from(values, (v) => Math.round(v * scale) / scale);
}
export function handMeshes(
	world: Record<"L" | "R", Matrix4>,
	add: ReturnType<typeof editRig>["add"],
	joints: Record<"L" | "R", Map<string, number>>,
	sculpt: Matrix4,
	fitted: boolean,
	joinedHands = false,
) {
	const { points, faces } = handSurface(fitted, joinedHands);
	// Preserve a narrow wrist inside the cuff as the palm widens.
	if (fitted)
		for (const { p } of points) {
			const u = Math.max(0, Math.min(1, (p.z + 1) / 9));
			const width = 0.77 + 0.23 * u * u * (3 - 2 * u);
			p.x *= width;
			p.y *= width;
		}
	const normals = points.map(() => new Vector3());
	const pieces = new Map<string, number[]>();
	const p = (i: number) => required(points[i]).p;
	for (const { part, loop } of faces) {
		const [a, b, c, d] = loop as [number, number, number, number];
		const normal = p(c)
			.clone()
			.sub(p(a))
			.cross(p(d).clone().sub(p(b)))
			.normalize();
		for (const i of loop) required(normals[i]).add(normal);
		// The latest sculpt stores the skin in one mesh. Keep the shared
		// vertices at the webs, with each nail in its own material slot.
		const piece = joinedHands && !/nails$/i.test(part) ? "Palms" : part;
		if (!pieces.has(piece)) pieces.set(piece, []);
		required(pieces.get(piece)).push(a, b, c, a, c, d);
	}
	return (name: string, primitive: Primitive) => {
		const triangles = pieces.get(name);
		if (!triangles) return false;
		const uv: number[] = [],
			position: number[] = [],
			tangent: number[] = [],
			normal: number[] = [],
			indices: number[] = [],
			bones: number[] = [],
			weights: number[] = [],
			colors: number[] = [];
		const nail = name.endsWith("nails") || name.endsWith("Nails");
		for (const side of ["L", "R"] as const) {
			const mirror = side === "R";
			const matrix = world[side]
				.clone()
				.multiply(new Matrix4().makeScale(mirror ? -1 : 1, 1, 1))
				.multiply(sculpt);
			const lookup = new Map<number, number>();
			for (const i of new Set(triangles)) {
				const { p: point, skin, shade } = required(points[i]);
				const v = point.clone().applyMatrix4(matrix);
				const n = required(normals[i]).clone().transformDirection(matrix);
				lookup.set(i, position.length / 3);
				position.push(...v.toArray());
				normal.push(...n.toArray());
				if (!nail) {
					uv.push((point.y + 0.41 * point.x) / 17, point.z / 17);
					const t = new Vector3(0.41, 1, 0).transformDirection(matrix);
					t.addScaledVector(n, -t.dot(n)).normalize();
					tangent.push(...t.toArray(), mirror ? -1 : 1);
					const blush = Math.max(0, (point.z - 12) / 30);
					colors.push(
						1 - 0.15 * shade,
						1 - 0.29 * shade - 0.1 * blush,
						1 - 0.33 * shade - 0.115 * blush,
						1,
					);
				}
				const used = Object.entries(skin)
					.filter(([, w]) => w > 0)
					.sort((a, b) => b[1] - a[1])
					.slice(0, 4);
				const sum = used.reduce((s, v) => s + v[1], 0);
				let remaining = 1024;
				used.forEach(([bone, w], k) => {
					const value =
						k === used.length - 1
							? remaining
							: Math.min(remaining, Math.round((w * 1024) / sum));
					if (value) {
						bones.push(required(joints[side].get(bone)));
						weights.push(value / 1024);
						remaining -= value;
					}
				});
				while (bones.length % 4) {
					bones.push(0);
					weights.push(0);
				}
			}
			for (let j = 0; j < triangles.length; j += 3) {
				for (const k of mirror ? [0, 2, 1] : [0, 1, 2])
					indices.push(required(lookup.get(required(triangles[j + k]))));
			}
		}
		const a = primitive.attributes;
		primitive.indices = add(new Uint16Array(indices), "SCALAR");
		a.POSITION = add(packed(position, 20), "VEC3", true, true);
		a.NORMAL = add(packed(normal, 14), "VEC3", true);
		a.JOINTS_0 = add(new Uint8Array(bones), "VEC4", true);
		a.WEIGHTS_0 = add(new Float32Array(weights), "VEC4", true);
		if (!nail) {
			a.TANGENT = add(packed(tangent, 14), "VEC4", true);
			a.TEXCOORD_0 = add(packed(uv, 12), "VEC2", true);
			a.COLOR_0 = add(packed(colors, 10), "VEC4", true);
		}
		return true;
	};
}
