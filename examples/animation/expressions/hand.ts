// Midnight's hands, in mm. X points out of the back of the hand, Y towards
// the thumb, Z from the cuff to the fingertips. Mirror only at export.
import { Vector3 } from "three";
import { required } from "./glb";

const vec = (x: number, y: number, z: number) => new Vector3(x, y, z);
export const fingers = [
	// A staggered knuckle line. The little finger sits lower and slightly forward.
	{
		name: "Index",
		base: vec(1.05, 8, 19.4),
		length: [8.6, 5.1, 5.35],
		radius: 2.48,
	},
	{
		name: "Middle",
		base: vec(1.48, 2.65, 20.2),
		length: [9.2, 5.95, 5.35],
		radius: 2.55,
	},
	{
		name: "Ring",
		base: vec(1.16, -2.62, 19.5),
		length: [8.65, 5.68, 5.15],
		radius: 2.36,
	},
	{
		name: "Pinky",
		base: vec(0.38, -7.26, 18.1),
		length: [7, 4.35, 4.52],
		radius: 2.07,
	},
] as const;
export const thumbBase = vec(-2, 6, 8.6);
export const thumbAxis = vec(-0.34, 0.57, 0.75).normalize();
const thumbBack = vec(0.61, 0.77, -0.31);
thumbBack.addScaledVector(thumbAxis, -thumbBack.dot(thumbAxis)).normalize();
export const thumbMiddle = thumbBase.clone().addScaledVector(thumbAxis, 8.6);
export const thumbTip = thumbMiddle.clone().addScaledVector(thumbAxis, 6.38);

type Weights = Record<string, number>;
type Vertex = { p: Vector3; skin: Weights; shade: number };
type Face = { part: string; loop: number[] };
function blend(vs: Vertex[], factors?: number[]): Vertex {
	const p = new Vector3(),
		skin: Weights = {};
	let shade = 0;
	vs.forEach((v, i) => {
		const w = factors ? required(factors[i]) : 1 / vs.length;
		p.addScaledVector(v.p, w);
		shade += v.shade * w;
		for (const [name, weight] of Object.entries(v.skin))
			skin[name] = (skin[name] ?? 0) + weight * w;
	});
	return { p, skin, shade };
}

// Subdivide the whole closed control cage before splitting at the material
// boundaries. Identical positions, normals and weights keep the webs sealed.
function smoothCage(cage: Vertex[], faces: Face[]) {
	const points = cage.slice();
	const children: Face[] = [];
	const neighbors = cage.map(() => ({
		centers: [] as Vertex[],
		edges: [] as Vertex[],
	}));
	const edges = new Map<
		number,
		{ index: number; centers: Vertex[]; ends: Vertex[] }
	>();
	for (const { part, loop } of faces) {
		const center = blend(loop.map((i) => required(cage[i])));
		const ci = points.push(center) - 1;
		const ring = loop.map((a, i) => {
			const b = required(loop[(i + 1) % loop.length]);
			const k = Math.min(a, b) * cage.length + Math.max(a, b);
			let edge = edges.get(k);
			if (!edge) {
				const ends = [required(cage[a]), required(cage[b])];
				const mid = blend(ends);
				edge = { index: points.push(mid) - 1, centers: [], ends };
				edges.set(k, edge);
				for (const id of [a, b]) required(neighbors[id]).edges.push(mid);
			}
			edge.centers.push(center);
			required(neighbors[a]).centers.push(center);
			return edge.index;
		});
		for (const [i, v] of loop.entries()) {
			children.push({
				part,
				loop: [
					v,
					required(ring[i]),
					ci,
					required(ring[(i + loop.length - 1) % loop.length]),
				],
			});
		}
	}
	for (const { index, ends, centers } of edges.values()) {
		if (centers.length !== 2) throw Error("手のメッシュに開いた縁があります。");
		points[index] = blend([...ends, ...centers]);
	}
	neighbors.forEach(({ centers, edges }, i) => {
		const n = centers.length;
		if (!n) return;
		points[i] = blend(
			[required(cage[i]), blend(centers), blend(edges)],
			[(n - 3) / n, 1 / n, 2 / n],
		);
	});
	return { points, faces: children };
}

const hand = { Wrist: 1 };
const between = (name: string, t: number): Weights => ({
	Wrist: 1 - t,
	[name]: t,
});
export function handSurface(fitted = false, joinedHands = false) {
	const cage: Vertex[] = [],
		faces: Face[] = [];
	const add = (p: Vector3, skin: Weights, shade = 0) =>
		cage.push({ p, skin, shade }) - 1;
	function bridge(part: string, a: number[], b: number[], skip: number[] = []) {
		for (const [i, v] of a.entries()) {
			if (skip.includes(i)) continue;
			const j = (i + 1) % a.length;
			faces.push({
				part,
				loop: [v, required(a[j]), required(b[j]), required(b[i])],
			});
		}
	}
	// Nine columns span the four metacarpals. At the last row, adjacent
	// finger roots share the two short edges on either side of each web.
	const palm: number[][] = [];
	const rows = [
		// height, half width, offset, back, palm, thumb mound
		[-6, 7.8, -1.45, 5.9, 5.8, 0],
		[-1.3, 7.85, -0.5, 5.35, 5, 0],
		[3.8, 8, 0.08, 4.82, 4.9, 0.7],
		[8.7, 8.94, 0.53, 4.5, 4.5, 2.2],
		[13.65, 9.66, 0.5, 4.55, 3.78, 1.6],
		[16.3, 9.84, 0.5, 4.65, 3.6, 0.65],
		[19.5, 9.85, 0.5, 4.4, 3.12, 0],
	] as const;
	const columns = [-9.28, -7.26, -5.1, -2.62, -0.04, 2.65, 5.35, 8, 10.55];
	for (const [i, [z, r, shift, back, pad, mound]] of rows.entries()) {
		const row: number[] = [];
		const last = i === rows.length - 1;
		const flare = Math.max(0, (i - 2) / 4);
		for (let j = 0; j < 20; j++) {
			const edge = j === 9 || j === 19;
			const col = j <= 8 ? j : j === 9 ? 8 : j === 19 ? 0 : 18 - j;
			const u = (col - 4) / 4;
			let y = (shift + r * u) * (1 - flare) + required(columns[col]) * flare;
			if (edge) y += u * (1.42 - 0.8 * flare);
			const arc = 1 - (0.12 + 0.25 * (1 - flare)) * u * u;
			const knuckle = joinedHands ? 1.04 : 1.36;
			const tendon = (col % 2 === 1 ? (last ? knuckle : 0.82) : -0.12) * flare;
			const thenar = mound * Math.exp(-((u - 0.55) ** 2) * 4);
			const x = edge
				? 0
				: j < 9
					? back * arc + tendon - 0.55 * flare * Math.max(-u, 0)
					: -pad * arc -
						thenar +
						0.8 * flare * (1 - Math.abs(u)) -
						0.76 * flare * Math.max(-u, 0);
			const height =
				z +
				flare *
					(0.65 -
						1.36 * u * u +
						0.71 * u +
						(j < 9 && col % 2 === 1 ? 0.45 : 0));
			let skin = hand as Weights;
			if (i < 2)
				skin = { Forearm: i === 0 ? 1 : 0.68, Wrist: i === 0 ? 0 : 0.32 };
			if (i === 3 && j >= 10 && j <= 13) skin = between("ThumbBase", 0.3);
			if (i >= 5 && !edge && col % 2 === 1) {
				const digit = required(fingers[(7 - col) / 2]);
				skin = between(
					`${digit.name}Base`,
					last ? (j < 9 ? 0.54 : 0.42) : 0.04,
				);
			}
			row.push(
				add(vec(x, y, height), skin, last && j < 9 && col % 2 === 0 ? 0.5 : 0),
			);
		}
		if (i > 0)
			bridge(
				"Palms",
				required(palm[i - 1]),
				row,
				i === 3 || i === 4 ? [8, 9] : [],
			);
		else faces.push({ part: "Palms", loop: [...row].reverse() });
		palm.push(row);
	}
	const at = (row: number, col: number) => required(required(palm[row])[col]);
	const top = rows.length - 1;
	const webs = [
		at(top, 19),
		...[-5.1, -0.04, 5.35].map((y, i) =>
			add(vec(0.46, y, 21.35 + i * 0.25), hand, 1),
		),
		at(top, 9),
	];
	// Rings follow the sections of each phalanx. Darken the fine folds on
	// the flexor side and soften the knuckle on the back of each joint.
	function digit(
		name: string,
		base: Vector3,
		direction: Vector3,
		back: Vector3,
		root: number[],
		length: readonly [number, number, number],
		radius: number,
	) {
		const thumb = name === "Thumb";
		const mesh = thumb ? "Thumbs" : name;
		const across = direction.clone().cross(back);
		const [a, b, c] = length;
		const end = a + b + c;
		let prev = root;
		const start = thumb ? "ThumbBase" : "Wrist";
		const prox = thumb ? "ThumbMiddle" : `${name}Base`;
		const mid = thumb ? "ThumbTip" : `${name}Middle`;
		const tip = `${name}Tip`;
		const mix = (first: string, second: string, t: number) => ({
			[first]: 1 - t,
			[second]: t,
		});
		const profile: [number, number, Weights, number][] = thumb
			? [
					[
						joinedHands ? -2.1 : -3.15,
						joinedHands ? 1.07 : 1.21,
						between(start, 0.45),
						0,
					],
					[
						joinedHands ? -1.02 : -1.28,
						joinedHands ? 1.06 : 1.12,
						{ Wrist: 0.28, [start]: 0.55, [prox]: 0.17 },
						0.08,
					],
					[0, 1.075, { Wrist: 0.13, [start]: 0.42, [prox]: 0.45 }, 0.15],
					[1.4, 1.04, { Wrist: 0.048, [start]: 0.152, [prox]: 0.8 }, 0.07],
					[3.5, 0.94, { [prox]: 1 }, 0],
					[a - 1.1, 0.93, mix(prox, mid, 0.08), 0],
					[a, 0.96, mix(prox, mid, 0.5), 0.47],
					[a + 1, 0.91, mix(prox, mid, 0.92), 0.23],
					[end - c * 0.48, 0.91, { [tip]: 1 }, 0],
					[end - 1.35, 0.78, { [tip]: 1 }, 0.04],
					[end - 0.36, 0.54, { [tip]: 1 }, 0.06],
					[end + 0.12, 0.22, { [tip]: 1 }, 0.08],
				]
			: [
					[a * 0.32, 1.079, mix(start, prox, 0.94), 0.17],
					[a * 0.64, 1.025, { [prox]: 1 }, 0],
					[
						a - (joinedHands ? 1.46 : 1),
						1.028,
						mix(prox, mid, joinedHands ? 0.14 : 0.09),
						0,
					],
					[
						a,
						fitted ? 1.022 : 1.085,
						mix(prox, mid, 0.5),
						fitted ? 0.32 : 0.58,
					],
					[
						a + (joinedHands ? 1.34 : 0.85),
						0.95,
						mix(prox, mid, joinedHands ? 0.86 : 0.91),
						0.22,
					],
					[a + b * 0.58, 0.88, { [mid]: 1 }, 0],
					[a + b - 0.67, 0.89, mix(mid, tip, 0.1), 0],
					[
						a + b,
						fitted ? 0.917 : 0.957,
						mix(mid, tip, 0.5),
						fitted ? 0.27 : 0.45,
					],
					[a + b + 0.77, 0.86, mix(mid, tip, 0.92), 0.25],
					[end - c * 0.48, 0.87, { [tip]: 1 }, 0],
					[end - 0.95, 0.78, { [tip]: 1 }, 0.04],
					[end - 0.25, 0.55, { [tip]: 1 }, 0.06],
					[end + 0.12, 0.21, { [tip]: 1 }, 0.1],
				];
		function point(d: number, x: number, y: number) {
			return base
				.clone()
				.addScaledVector(direction, d)
				.addScaledVector(back, x * radius)
				.addScaledVector(across, y * radius);
		}
		for (const [d, width, skin, crease] of profile) {
			const ring: number[] = [];
			for (let k = 0; k < 8; k++) {
				const angle = (k * Math.PI) / 4;
				const cos = Math.cos(angle),
					sin = Math.sin(angle);
				const dorsal = cos > 0;
				let x = cos * width * (dorsal ? 1.04 : 1.14);
				if (dorsal && d >= end - c + 0.7) x *= 0.88;
				if (!dorsal) x += crease * 0.22;
				if (!thumb && dorsal && d <= a + 0.85) x += 0.08 * cos;
				if (!thumb && dorsal && d === a)
					x += (joinedHands ? 0.025 : 0.155) * cos;
				// Leave space between the relaxed fingers past the webs.
				if (joinedHands && !thumb) x *= 0.977;
				if (d < 0.4 * a && !thumb) x += cos * 0.065;
				const flex = crease * (dorsal ? 0.55 : 1);
				const groove =
					!thumb && (k === 2 || k === 6) && d <= a + 0.85 ? 0.22 : 0;
				ring.push(
					add(
						point(d, x, sin * width * (joinedHands && !thumb ? 0.986 : 1.06)),
						skin,
						flex + groove + (k === 0 ? 0 : 0.08),
					),
				);
			}
			bridge(mesh, prev, ring);
			prev = ring;
		}
		faces.push({ part: mesh, loop: prev });
		// A curved, inset nail plate with rounded cuticle and free edge.
		const nail = thumb ? "Thumbnails" : `${name}Nails`;
		const cap: number[][] = [];
		for (const [u, w] of [
			[0, 0.42],
			[0.09, 0.61],
			[0.35, 0.65],
			[0.78, 0.65],
			[0.97, 0.57],
			[1, 0.31],
		] as const) {
			const ring: number[] = [];
			for (let k = 0; k < 10; k++) {
				const s = (k <= 4 ? k : 9 - k) / 2 - 1;
				const h =
					(joinedHands ? 0.874 : 0.84) -
					(joinedHands ? 0.215 : 0.232) * s * s -
					0.12 * (1 - u) ** 4 -
					0.17 * u ** 5 -
					(k >= 5 ? 0.26 : 0);
				ring.push(
					add(
						point(
							end -
								c * (0.851 - 0.675 * u + (0.06 * u - 0.045 * (1 - u)) * s * s),
							h,
							w * s * (joinedHands && !thumb ? 0.93 : 1),
						),
						{ [tip]: 1 },
					),
				);
			}
			if (cap.length) bridge(nail, required(cap.at(-1)), ring);
			else faces.push({ part: nail, loop: [...ring].reverse() });
			cap.push(ring);
		}
		faces.push({ part: nail, loop: required(cap.at(-1)) });
	}
	fingers.forEach(({ name, base, length, radius }, i) => {
		const j = 7 - 2 * i;
		const ring = [
			at(top, j),
			at(top, j + 1),
			required(webs[4 - i]),
			at(top, 17 - j),
			at(top, 18 - j),
			at(top, 19 - j),
			required(webs[3 - i]),
			at(top, j - 1),
		];
		digit(name, base, vec(0, 0, 1), vec(1, 0, 0), ring, length, radius);
	});
	// The thumb opens directly into the radial side of the palm. There is
	// no second overlapping surface where the thumb meets the index finger.
	const hole = [
		at(3, 8),
		at(2, 8),
		at(2, 9),
		at(2, 10),
		at(3, 10),
		at(4, 10),
		at(4, 9),
		at(4, 8),
	];
	digit(
		"Thumb",
		thumbMiddle,
		thumbAxis,
		thumbBack,
		hole,
		[6.38, 0, 6.23],
		2.94,
	);
	return smoothCage(cage, faces);
}
