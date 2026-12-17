import { MathUtils, type Matrix4, Vector3 } from "three";
import type { editRig, Primitive } from "./glb";

const smooth = MathUtils.smoothstep;
const bell = (n: number) => Math.exp(-n * n);
type Weights = [number, number][];
export function skinMesh(
	add: ReturnType<typeof editRig>["add"],
	part: Primitive,
	points: Float32Array,
	weightsAt: (point: Vector3) => Weights,
) {
	const weights = new Float32Array((points.length / 3) * 4),
		indices = new Uint8Array(weights.length);
	const p = new Vector3();
	for (let i = 0; i < points.length / 3; i++) {
		const set = weightsAt(p.fromArray(points, i * 3)).filter(([, w]) => w > 0);
		if (!set.length || set.length > 4)
			throw Error("Invalid skin influence count");
		let sum = 0,
			assigned = 0,
			k = 4 * i;
		for (const [index, w] of set) {
			sum += w;
			const value = Math.round(sum * 256) - assigned;
			if (value > 0) {
				indices[k] = index;
				weights[k++] = value / 256;
				assigned += value;
			}
		}
		if (assigned !== 256) throw Error("Skin weights must sum to one");
	}
	part.attributes.JOINTS_0 = add(indices, "VEC4", true);
	part.attributes.WEIGHTS_0 = add(weights, "VEC4", true);
}

export function blend(a: number, b: number, t: number): Weights {
	return [
		[a, 1 - t],
		[b, t],
	];
}

// Work in the sculpt's local basis, before skinning. A moving inside fold
// and extra cloth on the outside of the hinge retain a rounded silhouette.
export function elbowFold(points: Float32Array, world: Matrix4, sign: number) {
	const local = world.clone().invert(),
		basis = world.clone().setPosition(0, 0, 0);
	const result = new Float32Array(points.length),
		v = new Vector3();
	for (let i = 0; i < points.length; i += 3) {
		v.fromArray(points, i).applyMatrix4(local);
		const d = v.z - 983;
		if (v.x * sign < 0 || Math.abs(d) > 140) continue;
		const x = Math.abs(v.x) - 313 - 0.19 * d,
			y = v.y + 25 - 0.002 * d * d;
		const inside = smooth(y, -24, 72),
			fold =
				bell((d + 0.21 * x + 32) / 13) -
				0.82 * bell((d + 0.21 * x + 15) / 10) +
				0.65 * bell((d + 0.15 * x - 22) / 16);
		const padding = bell(d / 76);
		const dr = padding * (4 + inside * fold * 7);
		v.set(
			((sign * x) / 76) * dr,
			(y / 86) * dr - 4.4 * padding,
			-inside * fold * 3,
		).applyMatrix4(basis);
		for (let j = 0; j < 3; j++)
			result[i + j] = Math.round(v.getComponent(j) * 100000) / 100000;
	}
	return result;
}
