import { Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Vec } from "../shared/schemas/scene";

// Sculta GLBs use Y-up metres. The editor uses Z-up millimetres.
export async function glbProbe(glb: Buffer) {
	const { scene } = await new GLTFLoader().parseAsync(
		Uint8Array.from(glb).buffer,
		"",
	);
	scene.updateMatrixWorld(true);
	const ray = new Raycaster();
	return ([x, y, z]: Vec, [dx, dy, dz]: Vec) => {
		ray.set(
			new Vector3(x, z, -y).multiplyScalar(0.001),
			new Vector3(dx, dz, -dy).normalize(),
		);
		const first = ray.intersectObject(scene, true)[0];
		return first ? first.distance * 1000 : undefined;
	};
}

export type GlbProbe = Awaited<ReturnType<typeof glbProbe>>;

export function throughHole(
	probe: GlbProbe,
	x: number,
	y: number,
	radius: number,
) {
	const passes = (x: number, y: number) =>
		probe([x, y, -1], [0, 0, 1]) === undefined;
	const axes = [
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1],
	] as const;
	return (
		passes(x, y) &&
		axes.every(
			([dx, dy]) =>
				passes(x + dx * (radius - 0.05), y + dy * (radius - 0.05)) &&
				!passes(x + dx * (radius + 0.05), y + dy * (radius + 0.05)),
		)
	);
}
