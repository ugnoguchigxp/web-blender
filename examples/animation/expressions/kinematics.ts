import { Euler, MathUtils, Quaternion, Vector3 } from "three";
import { turn } from "./gestures";

export type Arm = Record<"shoulder" | "upper" | "fore" | "hand", Quaternion>;
export type Segments = Record<"upper" | "fore" | "hand", Vector3>;
const rad = MathUtils.degToRad;
const smooth = MathUtils.smoothstep;
const x = new Vector3(1, 0, 0);
const y = new Vector3(0, 1, 0);
const identity = new Quaternion();
const relative = (arm: Arm) => arm.upper.clone().multiply(arm.fore);

export function endpoint(arm: Arm, links: Segments) {
	return links.hand
		.clone()
		.applyQuaternion(arm.fore)
		.add(links.fore)
		.applyQuaternion(arm.upper)
		.add(links.upper)
		.applyQuaternion(arm.shoulder);
}

// The model already has a bend in the bind pose. Solve the two-link triangle
// in the hinge plane, keeping the sculpt's off-axis component and elbow pole.
export function reach(
	arm: Arm,
	links: Segments,
	goal: Vector3,
	orientation: Quaternion,
) {
	const target = goal
		.clone()
		.applyQuaternion(arm.shoulder.clone().invert())
		.sub(links.upper);
	const { fore: a, hand: b } = links;
	const dot = (target.lengthSq() - a.lengthSq() - b.lengthSq()) / 2 - a.x * b.x;
	const scale = Math.hypot(a.y, a.z) * Math.hypot(b.y, b.z);
	const rest = Math.atan2(a.z * b.y - a.y * b.z, a.y * b.y + a.z * b.z);
	const flex = MathUtils.clamp(
		Math.acos(MathUtils.clamp(dot / scale, -1, 1)) - rest,
		0,
		rad(125),
	);
	arm.fore.setFromAxisAngle(x, -flex);
	const line = b
		.clone()
		.applyQuaternion(arm.fore)
		.add(a)
		.applyQuaternion(arm.upper);
	arm.upper.premultiply(
		new Quaternion().setFromUnitVectors(line.normalize(), target.normalize()),
	);
	arm.hand
		.copy(arm.shoulder)
		.multiply(relative(arm))
		.invert()
		.multiply(orientation)
		.normalize();
}

// Twist about the actual elbow-to-wrist axis, not a world-space axis.
// Both roll bones share the same line so wrist position and palm pose survive.
export function distributeTwist(hand: Quaternion, segment: Vector3) {
	const axis = segment.clone().normalize();
	const axial = hand.x * axis.x + hand.y * axis.y + hand.z * axis.z;
	const angle = 2 * Math.atan2(axial, hand.w);
	const roll = new Quaternion().setFromAxisAngle(
		axis,
		MathUtils.clamp(angle * 0.88, -rad(105), rad(105)) / 2,
	);
	const wrist = roll.clone().multiply(roll).invert().multiply(hand);
	return { roll, wrist };
}

export function articulatedArm(
	sample: (t: number) => Arm,
	links: Segments,
	side: "L" | "R",
	key: string,
	t: number,
	duration: number,
	fullBody = false,
	source?: { origin: Vector3; links: Segments; faceInset?: number },
) {
	const reference = sample(t);
	const sign = side === "L" ? 1 : -1;
	const end = duration - t;
	const pulse = smooth(t, 0, 0.32) * smooth(end, 0, 0.32);
	const folded = key === "thinking" || key === "admiration";
	const touch =
		folded || key === "apologetic" || (key === "worry" && side === "R");
	const timing = key === "downcast" ? 0.35 : 1;
	const arm: Arm = {
		shoulder: sample(t + 0.072 * pulse * timing).shoulder,
		upper: reference.upper.clone(),
		fore: sample(t - 0.043 * pulse * timing).fore,
		hand: sample(t - 0.085 * pulse * timing).hand,
	};
	const lift = smooth(identity.angleTo(arm.upper), rad(8), rad(93));
	const settle = Math.sin(6 * t) * Math.exp(-1.65 * t) * pulse;
	const raise = (key === "worry" ? -2 : 4.5) * lift + 1.7 * settle;
	const reachForward = (folded ? 4.1 : 2.2) * lift;
	arm.shoulder.multiply(
		new Quaternion().setFromEuler(
			new Euler(0, -sign * rad(reachForward), sign * rad(raise)),
		),
	);
	if (touch) {
		const arrival = folded
			? side === "R"
				? 1.03
				: 1.42
			: key === "worry"
				? 0.96
				: 1.07;
		const release = folded
			? side === "R"
				? 1.12
				: 1.54
			: key === "worry"
				? 0.9
				: 1.15;
		const contact =
			smooth(t, arrival * 0.42, arrival) * smooth(end, release * 0.42, release);
		if (contact > 0) {
			const goal = endpoint(reference, source?.links ?? links);
			if (source) goal.add(source.origin);
			// Tuck the lower hand just under the opposite elbow.
			if (folded) {
				const pad =
					side === "R"
						? new Vector3(-0.001, 0.0083, 0.0057)
						: new Vector3(-0.0008, 0.0015, 0.0078);
				// The slim full-length sleeve seats the fingertips closer to the arm.
				if (fullBody)
					pad.add(
						side === "R"
							? new Vector3(-0.0001, 0.00036, 0.0002)
							: new Vector3(0.0004, -0.00072, -0.00069),
					);
				goal.add(pad.applyAxisAngle(y, turn).multiplyScalar(contact));
			}
			const palm = arm.shoulder
				.clone()
				.multiply(relative(arm))
				.multiply(arm.hand);
			const targetPalm = reference.shoulder
				.clone()
				.multiply(relative(reference))
				.multiply(reference.hand);
			if (source) {
				// Offset the wrist by the extra palm length, then clear the sleeve
				// or opposing fingers along the surface normal in torso space.
				goal.add(
					new Vector3(0, key === "worry" ? 0.004 : 0.006, 0).applyQuaternion(
						targetPalm,
					),
				);
				const clearance = folded
					? side === "R"
						? new Vector3(-4.03e-5, 0.0004605, 0.0003557)
						: new Vector3(-0.000743, 0.0012401, 0.0011695)
					: key === "apologetic"
						? new Vector3(sign * 0.002, 0, 0)
						: new Vector3(-0.0001, 0.00002, 0.00005);
				if (key === "worry") clearance.z -= source.faceInset ?? 0;
				goal.add(clearance.applyAxisAngle(y, turn));
			}
			reach(
				arm,
				links,
				endpoint(arm, links).lerp(goal, contact),
				palm.slerp(targetPalm, contact),
			);
		}
	}
	// Route the hands around each other during approach and release. The
	// clearance vanishes with zero velocity before the contact hold.
	const arch = (s: number, peak: number, finish: number) =>
		smooth(s, 0.29, peak) * (1 - smooth(s, peak, finish));
	const gap =
		key === "apologetic"
			? 0.013 * (arch(t, 0.71, 1.07) + arch(end, 0.77, 1.15))
			: 0;
	const over = folded ? 0.01 * (arch(t, 0.63, 0.96) + arch(end, 0.7, 1.04)) : 0;
	if (gap || over) {
		const offset = new Vector3(sign * gap, 0, sign * over).applyAxisAngle(
			y,
			turn,
		);
		const palm = arm.shoulder
			.clone()
			.multiply(relative(arm))
			.multiply(arm.hand);
		reach(arm, links, endpoint(arm, links).add(offset), palm);
	}
	const { roll, wrist } = distributeTwist(arm.hand, links.hand);
	return {
		...arm,
		hand: wrist,
		roll,
		distal: roll,
		elbow: identity.clone().slerp(arm.fore, 0.5),
		scapula: identity.clone().slerp(arm.upper, 0.16),
		bend: identity.angleTo(arm.fore),
	};
}
