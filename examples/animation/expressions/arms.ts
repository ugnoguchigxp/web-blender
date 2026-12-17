import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import type { Profile } from "../../../web/src/animation/controls";
import { bodyRig } from "./body";
import { fingerRig } from "./fingers";
import { gesture, turn } from "./gestures";
import { type editRig, type Primitive, required } from "./glb";
import { handFrame, handMeshes } from "./handMesh";
import { articulatedArm } from "./kinematics";
import type { Pose } from "./performance";
import { blend, elbowFold, skinMesh } from "./tailoring";

const rad = MathUtils.degToRad;
const smooth = MathUtils.smoothstep;

// Invert the source sculpt's arm pose. Both sleeves and all fingers share
// this transform, including the slight asymmetry across the shoulders.
const torso = new Matrix4()
	.makeScale(0.0002, 0.0002, 0.0002)
	.multiply(new Matrix4().makeRotationX(-Math.PI / 2))
	.multiply(new Matrix4().makeRotationZ(turn))
	.multiply(new Matrix4().makeTranslation(0, 0, 1600))
	.multiply(new Matrix4().makeRotationX(Math.PI));
const world = torso
	.clone()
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
	packed: ReturnType<typeof editRig>,
	chest: number,
	controls: Map<string, Input>,
) {
	const { doc, add, floats, fullBody, fitted, joinedHands } = packed;
	const skeletonFrame = fitted ? torso : world;
	const sculpt = handFrame(fitted);
	// The full-length sculpt stands square with the sleeves 8° out. Use the
	// same frame for the sleeve geometry and the finger bind matrices.
	const bindFrame = (sign: number) =>
		fullBody
			? torso
					.clone()
					.multiply(new Matrix4().makeTranslation(sign * 250, 0, 670))
					.multiply(new Matrix4().makeRotationY(rad(sign * 8)))
					.multiply(new Matrix4().makeTranslation(-sign * 250, 0, -670))
			: world;
	const frames = { L: bindFrame(1), R: bindFrame(-1) };
	const inverse = {
		L: frames.L.clone().invert(),
		R: frames.R.clone().invert(),
	};
	const toBody = torso.clone().invert();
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
			const position = new Vector3(sign * x, y, z).applyMatrix4(skeletonFrame);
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
			const bind = matrix.clone().invert();
			if (fullBody && name !== "Shoulder" && name !== "Scapula")
				bind.multiply(skeletonFrame).multiply(inverse[side]);
			matrices.push(...bind.toArray());
			return { node, index, matrix };
		}
		// The source gestures used the tilted torso of the half-length portrait.
		// Record those local offsets only for the IK targets, never the rest pose.
		const originalPoint = (x: number, depth: number, h: number) =>
			new Vector3(sign * x, depth, h).applyMatrix4(world);
		const originalLink = (a: Vector3, b: Vector3) =>
			b
				.clone()
				.sub(a)
				.applyAxisAngle(new Vector3(0, 1, 0), -turn);
		const oldShoulder = originalPoint(106, 14, 611),
			oldArm = originalPoint(250, 15, 670),
			oldElbow = originalPoint(313, -25, 983);
		const source = fitted
			? {
					// Depth lost at the bridge determines where the palm can rest.
					faceInset: packed.portraitFit ? 0.00405 : 0,
					origin: oldShoulder
						.clone()
						.sub(new Vector3(sign * 106, 14, 611).applyMatrix4(torso)),
					links: {
						upper: originalLink(oldShoulder, oldArm),
						fore: originalLink(oldArm, oldElbow),
						hand: originalLink(oldElbow, originalPoint(330, 82, 1366)),
					},
				}
			: undefined;
		const shoulder = joint("Shoulder", parent, 106, 14, 611);
		const upper = joint("UpperArm", shoulder, 250, 15, 670);
		const fore = joint("Forearm", upper, 313, -25, 983);
		const elbow = joint("ElbowFold", upper, 313, -25, 983);
		const scapula = joint("Scapula", shoulder, 250, 15, 670);

		const roll = joint("ForearmRoll", fore, 313, -25, 983);
		const distal = joint("CuffRoll", roll, 313, -25, 983);
		const hand = joint("Wrist", distal, 330, fitted ? 42 : 82, 1366);
		const offset = (n: typeof upper) =>
			new Vector3().fromArray(
				required(required(doc.nodes[n.node]).translation),
			);
		const links = {
			upper: offset(upper),
			fore: offset(fore),
			hand: offset(hand),
		};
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
		required(controls.get(`Elbow${side}`)).targets.push({
			node: elbow.node,
			name: required(doc.nodes[elbow.node]).name,
			axis: "X",
			degrees: [0, -62.5],
		});
		input("Wrist", "手首の傾き", hand, "Z", [-35, 35], sign);
		return {
			shoulder,
			upper,
			fore,
			hand,
			joint,
			elbow,
			roll,
			distal,
			scapula,
			source,
			links,
		};
	}
	const sides = { L: chain("L"), R: chain("R") };
	const fingers = {
		L: fingerRig(
			sides.L.hand,
			sides.L.distal,
			sides.L.joint,
			skeletonFrame,
			sculpt,
			fitted,
			"L",
			joinedHands,
		),
		R: fingerRig(
			sides.R.hand,
			sides.R.distal,
			sides.R.joint,
			skeletonFrame,
			sculpt,
			fitted,
			"R",
			joinedHands,
		),
	};
	const body = bodyRig(packed, matrices, chest, chestPosition, sides);
	let sleeveNode: number | undefined;
	skin.inverseBindMatrices = add(new Float32Array(matrices), "MAT4");
	const hands = handMeshes(
		frames,
		add,
		{
			L: fingers.L.joints,
			R: fingers.R.joints,
		},
		sculpt,
		fitted,
		joinedHands,
	);
	function bind(
		node: number,
		name: string,
		points: Float32Array,
		primitive: Primitive,
	) {
		if (!armParts.has(name)) {
			if (hands(name, primitive)) return true;
			body.bind(name, points, primitive);
			return false;
		}
		skinMesh(add, primitive, points, (p) => {
			const side =
				p.clone().applyMatrix4(fullBody ? toBody : local).x > 0 ? "L" : "R";
			p.applyMatrix4(inverse[side]);
			const {
				scapula: sleeveCap,
				upper,
				fore,
				elbow,
				roll,
				distal,
				hand,
			} = sides[side];
			if (p.z < 835) {
				const cap = smooth(p.z + 0.28 * (Math.abs(p.x) - 260), 590, 791);
				const seam = fullBody
					? (1 - cap) * 0.48 * (1 - smooth(Math.abs(p.x), 182, 295))
					: (1 - cap) * 0.33 * (1 - smooth(Math.abs(p.x), 160, 250));
				return [
					[fullBody ? sides[side].shoulder.index : 0, seam],
					[sleeveCap.index, 1 - cap - seam],
					[upper.index, cap],
				];
			}
			if (p.z < 1113) {
				const u = (p.z - 983) / 130;
				const a = smooth(-u, 0, 1),
					b = smooth(u, 0, 1);
				const edge = (1 - a - b) * 0.115;
				return [
					[upper.index, a + edge],
					[elbow.index, 1 - a - b - 2 * edge],
					[fore.index, b + edge],
				];
			}
			if (p.z < 1215)
				return blend(fore.index, roll.index, smooth(p.z, 1113, 1215));
			if (p.z < 1350)
				return blend(roll.index, distal.index, 0.76 * smooth(p.z, 1215, 1350));
			const bend = 0.13 * smooth(p.z, 1350, 1368);
			return [
				[roll.index, 0.24],
				[distal.index, 0.76 - bend],
				[hand.index, bend],
			];
		});
		if (name === "Sleeves") {
			sleeveNode = node;
			const mesh = required(
				doc.meshes[required(required(doc.nodes[node]).mesh)],
			);
			mesh.extras = { targetNames: ["ElbowCloth_L", "ElbowCloth_R"] };
			mesh.weights = [0, 0];
			primitive.targets = [1, -1].map((sign, i) => {
				required(controls.get(i ? "ElbowR" : "ElbowL")).targets.push({
					node,
					name,
					morph: i,
					weights: [0, 1],
				});
				return {
					POSITION: add(
						elbowFold(points, i ? frames.R : frames.L, sign),
						"VEC3",
						true,
						true,
					),
				};
			});
		}
		return true;
	}
	function animate(
		poses: Pose[],
		fps: number,
		key: string,
		write: (
			node: number,
			path: "rotation" | "weights",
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
		body.animate(poses, fps, key, bakeRotation);
		const folds: number[][] = [];
		for (const side of ["L", "R"] as const) {
			// Key the neutral fingers too, so changing Blender actions clears
			// the previous gesture even when no digit moves in the new clip.
			const animateHand =
				key === "apologetic" ||
				key === "wry" ||
				key === "speaking" ||
				(side === "R" && key === "greeting") ||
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
			const chain = sides[side];
			const samples = poses.map((_, i) =>
				articulatedArm(
					(time) => {
						const pose = armPose(
							required(poses[Math.round(time * fps)]),
							key,
							time,
							duration,
							side,
						);
						if (fullBody) {
							// Rest with a little space between the wrist and the jacket. Fade
							// out the spread before the hand reaches its contact target.
							const rest =
								1 -
								smooth(
									new Quaternion().angleTo(pose.upper) +
										new Quaternion().angleTo(pose.fore),
									rad(4),
									rad(61),
								);
							pose.upper.premultiply(
								new Quaternion().setFromAxisAngle(
									new Vector3(0, 0, 1),
									rad(side === "L" ? 8 : -8) * rest,
								),
							);
						}
						if (fitted) {
							// An open hand hangs closer to vertical than the outward slope of the cuff.
							const relaxed =
								1 -
								smooth(
									new Quaternion().angleTo(pose.upper) +
										new Quaternion().angleTo(pose.fore),
									rad(13),
									rad(58),
								);
							const sign = side === "L" ? 1 : -1;
							pose.hand.premultiply(
								new Quaternion().setFromEuler(
									new Euler(
										rad((joinedHands ? -2.8 : -6) * relaxed),
										rad((joinedHands ? 18.5 : -6) * sign * relaxed),
										rad((joinedHands ? 0 : -5) * sign * relaxed),
									),
								),
							);
						}
						return pose;
					},
					chain.links,
					side,
					key,
					i / fps,
					duration,
					fullBody,
					chain.source,
				),
			);
			folds.push(
				samples.map(
					(s) => Math.round(1024 * smooth(s.bend, rad(12), rad(122))) / 1024,
				),
			);
			for (const part of [
				"shoulder",
				"upper",
				"fore",
				"hand",
				"elbow",
				"roll",
				"distal",
				"scapula",
			] as const) {
				bakeRotation(
					chain[part].node,
					samples.map((s) => s[part]),
				);
			}
		}
		write(
			required(sleeveNode),
			"weights",
			poses.flatMap((_, i) => folds.map((f) => required(f[i]))),
			Float32Array.from(poses, (_, i) => i / fps),
		);
	}
	return { bind, animate };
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
