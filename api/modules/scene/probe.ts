import { DoubleSide, Mesh, Raycaster, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
	type Checks,
	center,
	type Part,
	type Vec,
} from "../../../shared/schemas/scene";

// Sculta GLBs use Y-up metres. The editor uses Z-up millimetres.
export async function glbProbe(glb: Buffer) {
	const { scene } = await new GLTFLoader().parseAsync(
		Uint8Array.from(glb).buffer,
		"",
	);
	scene.updateMatrixWorld(true);
	// Include the exit face of each solid in this private measurement scene.
	scene.traverse((node) => {
		if (!(node instanceof Mesh)) return;
		const materials = Array.isArray(node.material)
			? node.material
			: [node.material];
		for (const material of materials) material.side = DoubleSide;
	});
	const ray = new Raycaster();
	return (
		[x, y, z]: Vec,
		[dx, dy, dz]: Vec,
		part?: string,
		mode: "distance" | "thickness" = "distance",
	) => {
		ray.set(
			new Vector3(x, z, -y).multiplyScalar(0.001),
			new Vector3(dx, dz, -dy).normalize(),
		);
		const target = part ? scene.getObjectByName(part) : scene;
		if (!target) return undefined;
		const hits = ray.intersectObject(target, true);
		const first = hits[0];
		if (!first) return undefined;
		if (mode === "distance") return first.distance * 1000;
		// A shared triangle edge can give multiple hits at the same surface.
		const exit = hits.find((hit) => hit.distance - first.distance > 1e-8);
		return exit ? (exit.distance - first.distance) * 1000 : undefined;
	};
}

export type GlbProbe = Awaited<ReturnType<typeof glbProbe>>;

const rounded = (n: number) => Math.round(n * 100000) / 100000;
const axes: Vec[] = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
];
// Sample the exported part alone. Other parts overlapping the ray must not
// provide a missing wall, bore or floor.
export function measureInterior(
	probe: GlbProbe | undefined,
	expected: Extract<Checks[number], { kind: "hole" | "tray" }>,
	part?: Part,
) {
	const missing = { expected, actual: null, passed: false };
	if (!probe || !part?.size) return missing;
	const bottom = part.bbox_min[2],
		top = part.bbox_max[2];
	const cast = (start: Vec, dir: Vec) => probe(start, dir, expected.part);
	const close = (a: number, b: number) =>
		Math.abs(a - b) <= expected.toleranceMm + 1e-5;
	if (expected.kind === "hole") {
		const [x, y] = expected.centerMm;
		if (cast([x, y, top + 1], [0, 0, -1]) !== undefined) return missing;
		const diameters: number[] = [];
		for (const fraction of [0.05, 0.5, 0.95]) {
			const z = bottom + part.size[2] * fraction;
			for (let i = 0; i < 8; i++) {
				const angle = (i * Math.PI) / 4;
				const dx = Math.cos(angle),
					dy = Math.sin(angle);
				const radius = cast([x, y, z], [dx, dy, 0]);
				if (radius === undefined) return missing;
				// Test the entire height for obstruction, including thin internal ledges.
				const inner = (expected.diameterMm - expected.toleranceMm) / 2 - 1e-5;
				if (
					inner > 0 &&
					cast([x + dx * inner, y + dy * inner, top + 1], [0, 0, -1]) !==
						undefined &&
					close(radius * 2, expected.diameterMm)
				)
					return missing;
				diameters.push(rounded(radius * 2));
			}
		}
		return {
			expected,
			actual: [Math.min(...diameters), Math.max(...diameters)],
			passed: diameters.every((d) => close(d, expected.diameterMm)),
		};
	}
	const [x, y] = center(part);
	const above: Vec = [x, y, top + 1];
	const down = cast(above, [0, 0, -1]);
	if (down === undefined || down <= 1 + 1e-5) return missing;
	const floor = top + 1 - down;
	const thickness = (start: Vec, dir: Vec) =>
		probe(start, dir, expected.part, "thickness");
	const base = thickness(above, [0, 0, -1]);
	if (base === undefined) return missing;
	const actual = [rounded(base)];
	for (const dir of axes) {
		const wall = thickness([x, y, (floor + top) / 2], dir);
		if (wall === undefined) return missing;
		actual.push(rounded(wall));
	}
	return {
		expected,
		actual,
		passed: actual.every(
			(v, i) => v > 0 && close(v, i ? expected.wallMm : expected.bottomMm),
		),
	};
}
