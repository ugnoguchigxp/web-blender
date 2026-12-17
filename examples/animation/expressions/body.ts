import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { bow, turn, waistRotation } from "./gestures";
import { type editRig, type Primitive, required } from "./glb";
import type { Pose } from "./performance";
import { blend, skinMesh } from "./tailoring";

const smooth = MathUtils.smoothstep,
	rad = MathUtils.degToRad;
const y = new Vector3(0, 1, 0);
const forward = new Vector3(1, 0, 0).applyAxisAngle(y, turn);
const side = new Vector3(0, 0, 1).applyAxisAngle(y, turn);
const hair =
	/^(Quiff|SpitCurl|Forelock|Parting|Cascade|Ash|Flick|Swoop|Marcel|Streak|Break|Lift|Turn|Wings|SweepBack)/;
export function bodyRig(
	{ doc, add, fullBody }: ReturnType<typeof editRig>,
	matrices: number[],
	chest: number,
	chestPosition: Vector3,
	sides: Record<
		"R" | "L",
		{ shoulder: { index: number }; scapula: { index: number } }
	>,
) {
	const skin = required(doc.skins[0]);
	const root = skin.skeleton,
		neck = required(skin.joints[1]),
		head = required(skin.joints[2]);
	function attach(
		name: string,
		parent: number,
		origin: Vector3,
		height: number,
		z = 0,
		x = 0,
	) {
		const pos = new Vector3(x, height, z).applyAxisAngle(y, turn);
		const node =
			doc.nodes.push({
				name: `${name}_JNT`,
				translation: pos.clone().sub(origin).toArray(),
			}) - 1;
		const base = required(doc.nodes[parent]);
		base.children ??= [];
		base.children.push(node);
		const index = skin.joints.push(node) - 1;
		matrices.push(...new Matrix4().makeTranslation(pos).invert().toArray());
		return { index, node, pos };
	}
	required(doc.nodes[root]).children = [];
	const hip = attach("Waist", root, new Vector3(), 0.091, 0.015);
	const lumbar = attach("Spine", hip.node, hip.pos, 0.12, 0.006);
	const thorax = attach("Thorax", lumbar.node, lumbar.pos, 0.155);
	required(doc.nodes[thorax.node]).children = [chest];
	required(doc.nodes[chest]).translation = chestPosition
		.clone()
		.sub(thorax.pos)
		.toArray();
	const neckPos = chestPosition
		.clone()
		.add(
			new Vector3().fromArray(required(required(doc.nodes[neck]).translation)),
		);
	const headPos = neckPos.add(
		new Vector3().fromArray(required(required(doc.nodes[head]).translation)),
	);
	const fringe = attach("Fringe", head, headPos, 0.284, 0.009);
	const tie = attach("Tie", chest, chestPosition, 0.207, 0.031);
	const hem = attach("Hem", hip.node, hip.pos, 0.086);
	// Feet remain planted for the upper-body clips. Each leg has independent
	// deform bones for posing the standing model after import.
	function leg(side: "L" | "R", sign: number) {
		const thigh = attach(
			`Thigh_${side}`,
			root,
			new Vector3(),
			0.066,
			0,
			0.023 * sign,
		);
		const shin = attach(
			`Shin_${side}`,
			thigh.node,
			thigh.pos,
			-0.073,
			0,
			0.027 * sign,
		);
		const foot = attach(
			`Foot_${side}`,
			shin.node,
			shin.pos,
			-0.193,
			-0.002,
			0.0294 * sign,
		);
		const toe = attach(
			`Toe_${side}`,
			foot.node,
			foot.pos,
			-0.219,
			0.033,
			0.032 * sign,
		);
		return { thigh, shin, foot, toe };
	}
	const legs = fullBody ? { L: leg("L", 1), R: leg("R", -1) } : undefined;
	function bind(name: string, points: Float32Array, primitive: Primitive) {
		if (
			legs &&
			/^(Trousers|Socks|Welt|Outsoles|Heels|HeelLifts|Treads|Quarters|ToeCaps|ToeSeams|Facings|Piping|Laces)$/.test(
				name,
			)
		) {
			skinMesh(add, primitive, points, (p) => {
				p.applyAxisAngle(y, -turn);
				const { thigh, shin, foot, toe } = p.x > 0 ? legs.L : legs.R;
				if (name === "Trousers" || name === "Socks") {
					if (p.y > 0.035)
						return blend(thigh.index, 3, smooth(p.y, 0.035, 0.079));
					if (p.y > -0.14)
						return blend(shin.index, thigh.index, smooth(p.y, -0.101, -0.047));
					return blend(foot.index, shin.index, smooth(p.y, -0.208, -0.17));
				}
				return blend(foot.index, toe.index, smooth(p.z, 0.025, 0.046));
			});
			return;
		}
		const lock = hair.test(name);
		const neckSkin = name === "Neck";
		const collar = name === "CollarBand" || name === "ShirtPoints";
		const necktie = name === "Necktie" || name === "TieBar";
		// "Edges" is hair near the ears. Keep its original head weights.
		const coat =
			(fullBody && name === "Hips") ||
			/^(Jacket|BackSeams|CenterBack|Lining|Darts|Vents|HipFlaps|HipWelts|Coat|Binding)/.test(
				name,
			);
		const shoulder =
			coat ||
			/^(Lapels|Shirt|Gorge|BreastPocket|PocketLip|Roll|Buttonhole)$/.test(
				name,
			);
		if (
			!(
				lock ||
				neckSkin ||
				collar ||
				necktie ||
				shoulder ||
				points.some((v, i) => i % 3 === 1 && v < 0.18)
			)
		)
			return;
		skinMesh(add, primitive, points, (p) => {
			const h = p.y;
			if (lock)
				return blend(2, fringe.index, 0.8 - 0.48 * smooth(h, 0.268, 0.296));
			if (neckSkin)
				return h < 0.231
					? blend(0, 1, smooth(h, 0.213, 0.231))
					: blend(1, 2, smooth(h, 0.231, 0.249));
			if (collar) return blend(0, 1, 0.24 * smooth(h, 0.209, 0.234));
			if (necktie) return blend(0, tie.index, smooth(0.208 - h, 0, 0.024));
			if (h < 0.099) {
				const base = smooth(h, 0.061, 0.099),
					flare = coat ? 0.74 * (1 - smooth(h, 0.052, 0.089)) : 0;
				return [
					[3, (1 - base) * (1 - flare)],
					[hip.index, base * (1 - flare)],
					[hem.index, flare],
				];
			}
			if (h < 0.135)
				return blend(hip.index, lumbar.index, smooth(h, 0.099, 0.135));
			const upper = smooth(h, 0.135, 0.18);
			if (!shoulder || h < 0.15) return blend(lumbar.index, 0, upper);
			p.applyAxisAngle(y, -turn);
			const chain = p.x > 0 ? sides.L : sides.R;
			const w = smooth(h, 0.15, 0.193) * smooth(Math.abs(p.x), 0.014, 0.055);
			const blade = w * (0.35 + 0.44 * smooth(-p.z, -0.015, 0.022));
			return [
				[lumbar.index, 1 - upper],
				[0, upper * (1 - w)],
				[chain.shoulder.index, upper * (w - blade)],
				[chain.scapula.index, upper * blade],
			];
		});
	}
	function animate(
		poses: Pose[],
		fps: number,
		key: string,
		bake: (node: number, rotations: Quaternion[]) => void,
	) {
		const duration = (poses.length - 1) / fps;
		const samples = poses.map((p, i) => {
			const t = i / fps,
				remaining = duration - t;
			const envelope = smooth(t, 0, 0.85) * smooth(remaining, 0, 1.05);
			const forwardLean = bow(key, t, duration);
			const shift =
				(
					{
						greeting: 2.1,
						worry: 1.8,
						joy: 1.3,
						curiosity: 1.4,
						thinking: 0.85,
						admiration: 0.85,
						speaking: 0.95,
					} as Record<string, number>
				)[key] ?? 0;
			const transfer = rad(
				shift * envelope * (0.84 + 0.16 * Math.sin(3.1 * t)),
			);
			const sway = rad(0.38 * Math.sin((2 * Math.PI * t) / 5) * envelope);
			const tilt = waistRotation(key, t, duration);
			const waist = new Quaternion()
				.setFromAxisAngle(side, transfer * 0.48 + sway)
				.multiply(tilt.clone().slerp(new Quaternion(), 0.38));
			const spine = new Quaternion()
				.setFromAxisAngle(forward, rad(forwardLean * 0.23))
				.multiply(new Quaternion().setFromAxisAngle(y, transfer * 0.62));
			const chestTilt = new Quaternion()
				.setFromAxisAngle(forward, rad(forwardLean * 0.15))
				.multiply(
					new Quaternion().setFromAxisAngle(
						side,
						0.48 * transfer - 0.38 * sway,
					),
				)
				.multiply(new Quaternion().setFromAxisAngle(y, transfer * 0.69));
			const delayed = required(poses[Math.max(0, i - 3)]);
			const diff = (id: string) =>
				((delayed[id] ?? 0) - (p[id] ?? 0)) * envelope;
			const drag =
				rad(bow(key, Math.max(0, t - 0.13), duration) - forwardLean) * envelope;
			const hairMotion = new Quaternion().setFromEuler(
				new Euler(
					rad(0.11 * diff("ParamAngleY")) + 0.15 * drag,
					rad(0.13 * diff("ParamAngleX")),
					rad(0.08 * diff("ParamAngleZ")),
				),
			);
			const tieMotion = new Quaternion()
				.setFromAxisAngle(
					forward,
					Math.min(0, -rad(forwardLean * 0.09) + 0.16 * drag),
				)
				.multiply(
					new Quaternion().setFromAxisAngle(
						side,
						0.29 * transfer + rad(diff("ParamBodyAngleZ") * 0.22),
					),
				);
			const hemMotion = new Quaternion()
				.setFromAxisAngle(forward, -rad(forwardLean * 0.51) + 0.17 * drag)
				.multiply(new Quaternion().setFromAxisAngle(side, -0.4 * transfer));
			return { waist, spine, chestTilt, hairMotion, tieMotion, hemMotion };
		});
		bake(
			hip.node,
			samples.map((s) => s.waist),
		);
		bake(
			lumbar.node,
			samples.map((s) => s.spine),
		);
		bake(
			thorax.node,
			samples.map((s) => s.chestTilt),
		);
		bake(
			fringe.node,
			samples.map((s) => s.hairMotion),
		);
		bake(
			tie.node,
			samples.map((s) => s.tieMotion),
		);
		bake(
			hem.node,
			samples.map((s) => s.hemMotion),
		);
	}
	return { bind, animate };
}
