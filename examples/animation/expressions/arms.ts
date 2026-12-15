import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import type { Profile } from "../../../web/src/animation/controls";
import { fingerRig } from "./fingers";
import { gesture, turn, waistRotation } from "./gestures";
import { type editRig, type Primitive, required } from "./glb";
import { handMeshes } from "./handMesh";
import type { Pose } from "./performance";

const rad = MathUtils.degToRad;
const smooth = MathUtils.smoothstep;

// Invert the source sculpt's arm pose. Both sleeves and all fingers share
// this transform, including the slight asymmetry across the shoulders.
const world = new Matrix4()
	.makeScale(0.0002, 0.0002, 0.0002)
	.multiply(new Matrix4().makeRotationX(-Math.PI / 2))
	.multiply(new Matrix4().makeRotationZ(turn))
	.multiply(new Matrix4().makeTranslation(0, 0, 1600))
	.multiply(new Matrix4().makeRotationX(Math.PI))
	.multiply(new Matrix4().makeTranslation(-26, -14, 1346))
	.multiply(new Matrix4().makeRotationY(rad(-2.55)))
	.multiply(new Matrix4().makeTranslation(0, 0, -1340));
const local = world.clone().invert();
const armParts = new Set([
	"Sleeves",
	"Cuffs",
	"SleeveHems",
	"CuffRims",
	"CuffButtons",
]);
type Input = Profile["inputs"][number];
type Side = "L" | "R";

// The 2D A/B channels describe alternative drawings of the arms. Use their
// timing for the 3D shoulder swing, elbow flexion and wrist follow-through.
export function armPose(
	p: Pose,
	key: string,
	t: number,
	duration: number,
	side: Side,
) {
	const custom = gesture(key, t, duration, side);
	if (custom) return custom;
	const sign = side === "L" ? 1 : -1;
	const shoulder = p.ParamShoulder ?? 0;
	const a = (p[`ParamArm${side}A`] ?? 0) / 10;
	const b = (p[`ParamArm${side}B`] ?? 0) / 10;
	const hand = (p[`ParamHand${side}B`] ?? 0) / 10;
	const roll = p[`ParamHand${side}`] ?? 0;
	const breath = p.ParamBreath ?? 0;
	const envelope = smooth(t, 0, 0.82) * smooth(duration - t, 0, 1.22);
	const pulse = (hz: number, offset = 0) => (1 - Math.cos(t * hz + offset)) / 2;
	const right = side === "R";
	const greeting =
		key === "greeting"
			? smooth(t, 0.12, 1.28) * smooth(duration - t, 1.15, 2.35)
			: 0;
	const wave = right ? greeting : 0;
	const joy = Math.max(0, b) * (1 - greeting);
	const surprise =
		key === "surprise" || key === "surprised" ? Math.max(0, -a) : 0;
	const speech =
		key === "speaking" ? envelope * (0.48 + 0.52 * pulse(2.65, sign * 1.7)) : 0;
	const present = (right ? 1 : 0.42) * speech;

	const beat = Math.max(0, -a) * (0.6 + 0.4 * pulse(1.65));
	const pendulum = envelope * Math.sin(1.23 * t + sign * 0.54);
	const flutter = Math.sin(5.8 * t) * wave;
	const shrug = 3.4 * shoulder + breath * 0.66 + 1.9 * wave;
	const lift =
		0.8 * sign * pendulum +
		3.8 * beat +
		16 * joy +
		21 * surprise +
		18 * present +
		53 * wave;
	const spread =
		0.85 * breath +
		0.42 * pendulum +
		3.8 * Math.abs(a) +
		4 * Math.abs(b) +
		13 * joy +
		9 * surprise +
		6 * present +
		34 * wave;
	const twist = -13 * joy - 15 * surprise - 22 * present + 48 * wave;
	const bend =
		1.8 * breath +
		0.85 * envelope +
		8 * beat +
		5 * Math.abs(b) +
		70 * joy +
		87 * surprise +
		52 * present +
		96 * wave;
	const wrist = 0.45 * pendulum + 5 * roll + 6 * hand + 11 * flutter;
	return {
		shoulder: new Quaternion()
			.setFromAxisAngle(new Vector3(0, 1, 0), turn)
			.multiply(
				new Quaternion().setFromEuler(new Euler(0, 0, rad(sign * shrug))),
			),
		upper: new Quaternion().setFromEuler(
			new Euler(-rad(lift), rad(sign * twist), rad(sign * spread), "ZXY"),
		),
		fore: new Quaternion().setFromEuler(new Euler(-rad(bend), 0, 0)),
		hand: new Quaternion().setFromEuler(
			new Euler(
				rad(7 * present - 9 * surprise - 9 * wave),
				rad(sign * (-58 * wave - 14 * present)),
				rad(sign * wrist),
			),
		),
	};
}

export function armRig(
	{ doc, add, floats }: ReturnType<typeof editRig>,
	chest: number,
	controls: Map<string, Input>,
) {
	const skin = required(doc.skins[0]);
	const matrices = [
		...floats(skin.inverseBindMatrices),
		...new Matrix4().toArray(),
	];
	const chestPosition = new Vector3().fromArray(
		required(required(doc.nodes[chest]).translation),
	);
	const parent = {
		node: chest,
		matrix: new Matrix4().makeTranslation(chestPosition),
	};
	function chain(side: Side) {
		const sign = side === "L" ? 1 : -1;
		const label = side === "L" ? "左" : "右";
		function joint(
			name: string,
			base: typeof parent,
			x: number,
			y: number,
			z: number,
		) {
			const position = new Vector3(sign * x, y, z).applyMatrix4(world);
			const matrix = new Matrix4().makeRotationY(turn).setPosition(position);
			const relative = base.matrix.clone().invert().multiply(matrix);
			const translation = new Vector3()
				.setFromMatrixPosition(relative)
				.toArray();
			const rotation = new Quaternion()
				.setFromRotationMatrix(relative)
				.toArray();
			const node =
				doc.nodes.push({ name: `${name}_${side}_JNT`, translation, rotation }) -
				1;
			const previous = required(doc.nodes[base.node]);
			previous.children ??= [];
			previous.children.push(node);
			const index = skin.joints.push(node) - 1;
			matrices.push(...matrix.clone().invert().toArray());
			return { node, index, matrix };
		}
		const shoulder = joint("Shoulder", parent, 106, 14, 611);
		const upper = joint("UpperArm", shoulder, 250, 15, 670);
		const fore = joint("Forearm", upper, 313, -25, 983);
		const hand = joint("Wrist", fore, 330, 82, 1366);
		function input(
			id: string,
			text: string,
			{ node }: typeof upper,
			axis: "X" | "Y" | "Z",
			range: [number, number],
			direction: number,
		) {
			const name = required(doc.nodes[node]).name;
			controls.set(id + side, {
				id: id + side,
				label: label + text,
				range,
				default: 0,
				targets: [
					{
						node,
						name,
						axis,
						degrees: [direction * range[0], direction * range[1]],
					},
				],
			});
		}
		input("ShoulderLift", "肩の上げ下げ", shoulder, "Z", [-6, 8], sign);
		input("ArmLift", "腕の前後", upper, "X", [-20, 85], -1);
		input("ArmSpread", "腕の開き", upper, "Z", [-8, 80], sign);
		input("Elbow", "肘の曲げ", fore, "X", [0, 125], -1);
		input("Wrist", "手首の傾き", hand, "Z", [-35, 35], sign);
		return { shoulder, upper, fore, hand, joint };
	}
	const sides = { L: chain("L"), R: chain("R") };
	const fingers = {
		L: fingerRig(sides.L.hand, sides.L.fore, sides.L.joint, world, "L"),
		R: fingerRig(sides.R.hand, sides.R.fore, sides.R.joint, world, "R"),
	};
	// Insert the waist after calculating the original shoulder bind frames.
	// The resting chest stays at the same model-space position.
	const hip = new Vector3(0, 0.091, 0.015).applyAxisAngle(
		new Vector3(0, 1, 0),
		turn,
	);
	const waist =
		doc.nodes.push({
			name: "Waist_JNT",
			translation: hip.toArray(),
			children: [chest],
		}) - 1;
	required(doc.nodes[skin.skeleton]).children = [waist];
	required(doc.nodes[chest]).translation = chestPosition.sub(hip).toArray();
	const waistIndex = skin.joints.push(waist) - 1;
	matrices.push(...new Matrix4().makeTranslation(hip).invert().toArray());
	skin.inverseBindMatrices = add(new Float32Array(matrices), "MAT4");
	const hands = handMeshes(world, add, {
		L: fingers.L.joints,
		R: fingers.R.joints,
	});
	function bind(name: string, points: Float32Array, primitive: Primitive) {
		if (!armParts.has(name)) return hands(name, primitive);
		const attributes = primitive.attributes;
		const weights = new Float32Array((points.length / 3) * 4);
		const joints = new Uint8Array(weights.length);
		const p = new Vector3();
		for (let i = 0; i < points.length / 3; i++) {
			p.fromArray(points, 3 * i).applyMatrix4(local);
			const { shoulder, upper, fore, hand } = p.x > 0 ? sides.L : sides.R;
			const [first, second, w] =
				p.z < 835
					? [
							shoulder,
							upper,
							smooth(p.z + 0.53 * (Math.abs(p.x) - 245), 581, 762),
						]
					: p.z < 1240
						? [upper, fore, smooth(p.z, 853, 1113)]
						: [fore, hand, smooth(p.z, 1353, 1405)];
			const amount = Math.round(256 * w) / 256;
			if (amount < 1) {
				joints[4 * i] = first.index;
				weights[4 * i] = 1 - amount;
			}
			if (amount > 0) {
				const index = 4 * i + (amount === 1 ? 0 : 1);
				joints[index] = second.index;
				weights[index] = amount;
			}
		}
		attributes.JOINTS_0 = add(joints, "VEC4", true);
		attributes.WEIGHTS_0 = add(weights, "VEC4", true);
		return true;
	}
	function animate(
		poses: Pose[],
		fps: number,
		key: string,
		write: (
			node: number,
			path: "rotation",
			values: number[],
			times: Float32Array,
		) => void,
	) {
		function bakeRotation(node: number, rotations: Quaternion[]) {
			const frames = rotationKeys(rotations);
			write(
				node,
				"rotation",
				// 18 fractional bits keep quaternion rounding under 0.00044°.
				frames.flatMap((i) =>
					required(rotations[i])
						.toArray()
						.map((v) => Math.round(v * 262144) / 262144),
				),
				Float32Array.from(frames, (i) => i / fps),
			);
		}
		const duration = (poses.length - 1) / fps;
		const waistKeys = poses.map((_, i) =>
			waistRotation(key, i / fps, duration),
		);
		bakeRotation(waist, waistKeys);
		for (const side of ["L", "R"] as const) {
			// Key the neutral fingers too, so changing Blender actions clears
			// the previous gesture even when no digit moves in the new clip.
			const animateHand =
				key === "apologetic" ||
				(side === "L" && (key === "thinking" || key === "admiration")) ||
				(side === "R" &&
					(key === "joy" || key === "curiosity" || key === "worry"));
			for (const { node, sample } of fingers[side].channels) {
				if (animateHand)
					bakeRotation(
						node,
						poses.map((_, i) => sample(key, i / fps, duration)),
					);
				else
					write(
						node,
						"rotation",
						sample("", 0, duration).toArray(),
						new Float32Array([0]),
					);
			}
			const samples = poses.map((p, i) =>
				armPose(p, key, i / fps, (poses.length - 1) / fps, side),
			);
			for (const part of ["shoulder", "upper", "fore", "hand"] as const) {
				bakeRotation(
					sides[side][part].node,
					samples.map((sample) => sample[part]),
				);
			}
		}
	}
	return { bind, animate, waistIndex };
}

// Keep sharp gestures at full resolution. Omit a key only if spherical
// interpolation reproduces every removed frame to within 0.02 degrees.
export function rotationKeys(values: Quaternion[]) {
	const frames = [0];
	const q = new Quaternion();
	function simplify(a: number, b: number) {
		let limit = rad(0.0195);
		let split = a;
		for (let i = a + 1; i < b; ++i) {
			q.slerpQuaternions(
				required(values[a]),
				required(values[b]),
				(i - a) / (b - a),
			);
			const error = q.angleTo(required(values[i]));
			if (error > limit) {
				split = i;
				limit = error;
			}
		}
		if (split === a) frames.push(b);
		else {
			simplify(a, split);
			simplify(split, b);
		}
	}
	if (values.length > 1) simplify(0, values.length - 1);
	return frames;
}
