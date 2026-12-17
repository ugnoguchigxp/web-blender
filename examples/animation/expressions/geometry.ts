// Midnight's sculpt was built in head-local right/forward/down coordinates.
// The glTF stores the sculpt's head angle in the vertices, not the joint.
import { MathUtils, Matrix4, Vector3 } from "three";
import { vowels } from "../../../web/src/animation/vowels";
import { required } from "./glb";

type V = [number, number, number];
const rad = MathUtils.degToRad;
function faceFrame(fitted: boolean) {
	const head = new Matrix4()
		.makeScale(0.0002, 0.0002, 0.0002)
		.multiply(new Matrix4().makeRotationX(-Math.PI / 2))
		.multiply(new Matrix4().makeRotationZ(rad(fitted ? 33 : 28)))
		.multiply(new Matrix4().makeTranslation(0, 0, 1600))
		.multiply(new Matrix4().makeRotationX(Math.PI))
		.multiply(
			fitted
				? new Matrix4().makeTranslation(0, -18, 299)
				: new Matrix4().makeTranslation(4, 0, 298),
		)
		.multiply(new Matrix4().makeRotationY(rad(fitted ? 0 : -6.8)))
		.multiply(new Matrix4().makeRotationX(rad(fitted ? -3 : -1.8)))
		.multiply(new Matrix4().makeTranslation(0, 0, -285))
		.multiply(
			fitted
				? new Matrix4().makeScale(0.888, 0.967, 0.953)
				: new Matrix4().makeScale(0.953, 1, 0.984),
		);
	const local = head.clone().invert();
	const delta = head.clone().setPosition(0, 0, 0);
	return { local, delta };
}
const portrait = faceFrame(false),
	upright = faceFrame(true);
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const bell = (x: number) => Math.exp(-x * x);
const smooth = (v: number) => MathUtils.smoothstep(v, 0, 1);
const zero: V = [0, 0, 0];
export type Shape = {
	id: string;
	label: string;
	range: [number, number];
	weights: [number, number];
	rest: number;
	positions: Float32Array;
	colors?: Float32Array;
};

export function shapeKeys(
	name: string,
	positions: Float32Array,
	fitted = false,
) {
	const { local, delta } = fitted ? upright : portrait;
	const keys: Shape[] = [];
	const vertices = Array.from({ length: positions.length / 3 }, (_, i) =>
		new Vector3().fromArray(positions, i * 3).applyMatrix4(local),
	);
	function shape(
		id: string,
		label: string,
		move: (p: Vector3) => V,
		range: [number, number] = [0, 1],
		weights = range,
		rest = 0,
		tint?: (p: Vector3) => V,
	) {
		const d = new Float32Array(positions.length);
		const colors = tint ? new Float32Array(vertices.length * 4) : undefined;
		const displacement = new Vector3();
		for (const [i, p] of vertices.entries()) {
			const v = displacement.fromArray(move(p)).applyMatrix4(delta);
			// Quantize displacements to 5 micrometres, well below a rendered pixel.
			for (let j = 0; j < 3; j++)
				d[i * 3 + j] = Math.round(v.getComponent(j) * 200000) / 200000;
			if (tint && colors) colors.set(tint(p), i * 4);
		}
		keys.push({ id, label, range, weights, rest, positions: d, colors });
	}
	const eye = ["Iris", "Limbus", "Pupils", "Catchlight"].includes(name);
	for (const [side, which, sign] of [
		["L", "左", 1],
		["R", "右", -1],
	] as const) {
		const onSide = (fn: (x: number, p: Vector3) => V) => (p: Vector3) =>
			p.x * sign > 0 ? fn(Math.abs(p.x), p) : zero;
		if (name === "Brows") {
			shape(
				`ParamBrow${side}Y`,
				`${which}眉の高さ`,
				onSide((x) => [0, -1.1, -9.5 + (1.8 * (x - 47)) / 35]),
				[-1, 1],
			);
			shape(
				`ParamBrow${side}Angle`,
				`${which}眉の傾き`,
				onSide((x) => [0, 0, (6.8 * (x - 48)) / 36]),
				[-1, 1],
			);
			shape(
				`ParamBrow${side}Form`,
				`${which}眉の形`,
				onSide((x) => [0, 0.35, -4.8 * bell((x - 37) / 19)]),
				[-1, 1],
			);
			shape(
				`ParamBrow${side}X`,
				`${which}眉の左右`,
				onSide((x) => [3.6, -(x - 20) * 0.032 * sign, 0]),
				[-1, 1],
			);
		}
		if (eye || ["Sclera", "UpperLid", "LowerLid", "Lashes"].includes(name)) {
			shape(
				`ParamEye${side}Open`,
				`${which}目の開き`,
				onSide((x, p) => {
					const arch = clamp(1 - ((x - 48) / 27) ** 2);
					if (name === "UpperLid")
						return [
							0,
							1.6 * arch,
							(7.9 * arch + 1.1) * (0.38 + 0.62 * smooth((p.z - 267) / 10)),
						];
					if (name === "Lashes") return [0, 2.65 * arch, 8.15 * arch + 0.65];
					if (name === "LowerLid") return [0, 1.65 * arch, -1.45 * arch];
					// Retract the cornea as the lid sweeps over it; keep the catchlight
					// behind the eyelash throughout closure, also at oblique angles.
					return [0, name === "Sclera" ? -5.4 : -8.5, (284 - p.z) * 0.58];
				}),
				[0, 1.2],
				[1, -0.2],
				1,
			);
		}
		if (["LowerLid", "Lashes", "UpperLid"].includes(name)) {
			shape(
				`ParamEye${side}Smile`,
				`${which}目の笑み`,
				onSide((x) => {
					const arch = bell((x - 48) / 20);
					return name === "LowerLid"
						? [0, 2 * arch, -3.2 * arch]
						: [0, 0, -1.8 * arch];
				}),
			);
		}
	}
	if (name === "LowerLid") {
		shape(
			"ParamEyeBallY",
			"視線の上下",
			(p) => [0, 0, -0.86 * bell((Math.abs(p.x) - 48) / 22)],
			[-1, 1],
		);
	}
	if (eye) {
		shape(
			"ParamEyeBallX",
			"視線の左右",
			(p) => [6.0, -Math.sign(p.x) * 0.92, 0],
			[-1, 1],
		);
		shape("ParamEyeBallY", "視線の上下", () => [0, -0.12, -2.55], [-1, 1]);
	}
	if (["UpperLip", "LowerLip", "Smile", "Face"].includes(name)) {
		for (const v of vowels) {
			shape(v.id, `口形「${v.label}」`, (p) => {
				const x = Math.abs(p.x);
				const mask =
					name === "Face"
						? smooth((p.y - 62) / 30) *
							bell((p.z - 367) / 23) *
							bell((x - 33) / 32)
						: 1;
				const amount = mask * (name === "Face" ? 0.62 : 1);
				return [
					p.x * v.width * amount,
					(v.round * 4.1 + 0.8 * v.width) * amount,
					((name === "Face" ? 2.2 : 1) * v.round - 4 * v.width) *
						amount *
						smooth((x - 5) / 30),
				];
			});
		}
		shape(
			"ParamMouthForm",
			"口角",
			(p) => {
				const x = Math.abs(p.x),
					corner = smooth((x - 6) / 37);
				const mask =
					name === "Face"
						? smooth((p.y - 67) / 30) *
							bell((p.z - 366) / 14) *
							bell((x - 30) / 27)
						: 1;
				return [
					Math.sign(p.x) * corner * 3.6 * mask,
					-corner * 1.1 * mask,
					(1.3 - 8.4 * corner) * mask,
				];
			},
			[-1, 1],
		);
		shape(
			"ParamMouthOpenY",
			"口の開き",
			(p) => {
				const round = clamp(1 - (p.x / 40) ** 2);
				if (name === "Face") {
					const jaw = smooth((p.z - 358) / 41) * smooth((p.y - 27) / 71);
					const cheek =
						bell((Math.abs(p.x) - 48) / 25) *
						bell((p.z - 345) / 26) *
						smooth((p.y - 58) / 29);
					return [
						-Math.sign(p.x) * 1.5 * cheek,
						-2.2 * jaw - 0.85 * cheek,
						10.5 * jaw + 2 * cheek,
					];
				}
				if (name === "Smile") {
					// Follow the asymmetric seam of the original half-smile. Its
					// inner surface recedes behind both lips as the jaw drops.
					const line = [
						363.3, 364.9, 365.9, 366.9, 367.2, 367.4, 367.7, 368.1, 368.5,
						368.2, 367.8, 367.9, 368.1, 368.1, 367.9, 367.1, 366.3,
					];
					const x = MathUtils.clamp(p.x / 5 + 8, 0, 16);
					const z = MathUtils.lerp(
						required(line[Math.floor(x)]),
						required(line[Math.ceil(x)]),
						x % 1,
					);
					const gap = MathUtils.clamp((p.z - z) / 0.77, -1, 1);
					return [-0.045 * p.x, -2.8 * round, (5.6 + gap * 10.2) * round];
				}
				return [
					-0.045 * p.x,
					round * 2.15,
					(name === "UpperLip" ? -2.8 : 14) * round,
				];
			},
			[0, 0.7],
			[0, 0.7],
			0,
			name === "Smile" ? () => [-0.97, -0.97, -0.91] : undefined,
		);
	}
	if (name === "Face") {
		const blush = (p: Vector3) =>
			smooth((p.y - 63) / 22) *
			bell((Math.abs(p.x) - 62) / 25) *
			bell((p.z - 312) / 19);
		shape(
			"ParamCheek",
			"頬の赤み",
			(p) => [0, 1.65 * blush(p), -2 * blush(p)],
			[0, 1],
			[0, 1],
			0,
			(p) => {
				const amount = Math.round(80 * blush(p)) / 80;
				return [0, -0.53 * amount, -0.36 * amount];
			},
		);
	}
	return keys;
}
