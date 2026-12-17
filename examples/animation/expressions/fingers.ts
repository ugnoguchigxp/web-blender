import { MathUtils, Matrix4, Quaternion, Vector3 } from "three";
import { turn } from "./gestures";
import { fingers, thumbBase, thumbMiddle, thumbTip } from "./hand";

type Digit = "Thumb" | (typeof fingers)[number]["name"];
const rad = MathUtils.degToRad;
const smooth = MathUtils.smoothstep;
type Angles = [number, number, number, number];
// The first three controls curl the MCP, PIP and DIP. For the thumb
// the second angle opens the first metacarpal, then MCP and IP flex.
const rest: Record<Digit, Angles> = {
	Thumb: [0, 0, 18, 6],
	Index: [8, 12, 6, 0],
	Middle: [11, 17, 8, 0],
	Ring: [14, 20, 10, 0],
	Pinky: [17, 21, 11, 0],
};
// Offset the resting curl only. Keep the existing grip and contact angles
// after the hand has reached the face, sleeve or opposite palm.
const relaxedCurl: Record<Digit, Angles> = {
	Thumb: [-2, 8, -5, 2],
	Index: [0, 13, 1, -8.4],
	Middle: [2, 11, 1, -9.7],
	Ring: [3, 10, 0, -10.5],
	Pinky: [6.5, 10, 0, -11.6],
};
const fist: Record<Digit, Angles> = {
	Thumb: [-43, -56, 8, 8],
	Index: [69, 91, 40, 3.1],
	Middle: [76, 85, 44, 1.1],
	Ring: [81, 86, 41, -1.4],
	Pinky: [84, 80, 38, -4.3],
};
const together: Record<Digit, Angles> = {
	Thumb: [-22.23, -9, 18, 7],
	Index: [5.74, 2, 0, 0],
	Middle: [7.07, 1, 0, 0],
	Ring: [9.55, 2, 0, 0],
	Pinky: [16.34, 3, 0, 0],
};
const brow: Record<Digit, Angles> = {
	Thumb: [-31, -21, 15, 9],
	Index: [3, 2, 2, 0],
	Middle: [6, 4, 2, 0],
	Ring: [5, 4, 1, 0],
	Pinky: [2, 3, 1, 0],
};
export function fingerAngles(
	key: string,
	digit: Digit,
	t: number,
	duration: number,
): Angles {
	const offset = {
		Thumb: 0.017,
		Index: 0.0,
		Middle: 0.012,
		Ring: 0.03,
		Pinky: 0.048,
	}[digit];
	const phase = smooth(t, 0, 0.2) * smooth(duration - t, 0, 0.2);
	const lead = t - offset * phase;
	let target = rest[digit];
	let amount = 0;
	if (key === "thinking" || key === "admiration") {
		amount = smooth(t, 0.32, 1.15) * smooth(duration - t, 0.32, 1.15);
		if (digit === "Thumb") target = [-10, 0, 17, 6];
		if (digit === "Pinky") target = [13, 19, 9, 0];
	} else if (key === "greeting" || key === "wry" || key === "speaking") {
		amount = smooth(lead, 0.23, 1.16) * smooth(duration - t, 0.28, 1.27);
		const spread = { Thumb: 0, Index: 4, Middle: 1, Ring: -2, Pinky: -6 }[
			digit
		];
		const relax = key === "speaking" ? 0.77 : key === "wry" ? 0.62 : 0.32;
		if (digit === "Thumb") target = [-10, -10, 13, 6];
		else
			target = [
				rest[digit][0] * relax + 2 * Math.sin(5.8 * lead),
				rest[digit][1] * relax,
				rest[digit][2] * relax,
				spread * (1 - relax),
			];
	} else if (key === "apologetic" || key === "worry") {
		amount = smooth(lead, 0.2, 0.91) * smooth(duration - t, 0.2, 0.92);
		target = (key === "worry" ? brow : together)[digit];
	} else if (key === "joy" || key === "curiosity") {
		const snap = key === "joy";
		amount =
			smooth(lead, 0.15, 0.74) *
			(snap ? 1 - smooth(t, 1.55, 2.22) : smooth(duration - t, 0.27, 1.12));
		target = fist[digit];
		if (snap) {
			const release = smooth(t, 1.18, 1.27);
			if (digit === "Thumb")
				target = [7.88 * (1 - release), 34.48 - 57.48 * release, 13.4, 2.63];
			if (digit === "Index") target = [-7, 7, 4, 0];
			if (digit === "Middle")
				target = [
					23 + 53 * release,
					54.52 + 30.48 * release,
					21.07 + 22.93 * release,
					0,
				];
		}
	}
	return target.map((v, i) => (v - (rest[digit][i] ?? 0)) * amount) as Angles;
}

type Joint = { index: number; node: number; matrix: Matrix4 };
type Attach = (
	name: string,
	parent: Joint,
	x: number,
	y: number,
	z: number,
) => Joint;
export function fingerRig(
	hand: Joint,
	fore: Joint,
	attach: Attach,
	world: Matrix4,
	sculpt: Matrix4,
	fitted: boolean,
	side: "R" | "L",
	joinedHands = false,
) {
	const sign = side === "R" ? -1 : 1;
	const basis = new Matrix4()
		.makeRotationY(-turn)
		.multiply(world)
		.multiply(new Matrix4().makeScale(sign, 1, 1))
		.multiply(sculpt);
	const curl = new Vector3(0, -sign, 0).transformDirection(basis);
	const across = new Vector3(sign, 0, 0).transformDirection(basis);
	const roll = new Vector3(0, 0, sign).transformDirection(basis);
	const joints = new Map([
		["Wrist", hand.index],
		["Forearm", fore.index],
	]);
	const channels: {
		node: number;
		sample: (key: string, t: number, duration: number) => Quaternion;
	}[] = [];
	function joint(
		name: Digit,
		part: "Base" | "Middle" | "Tip",
		parent: Joint,
		p: Vector3,
	) {
		const origin = p.clone().applyMatrix4(sculpt);
		const bone = attach(name + part, parent, origin.x, origin.y, origin.z);
		joints.set(name + part, bone.index);
		channels.push({
			node: bone.node,
			sample(key, t, duration) {
				const angles = fingerAngles(key, name, t, duration);
				// Empty clip keys sample the resting pose on the inactive side.
				const relaxed = key
					? 1 - smooth(Math.min(t, duration - t), 0.1, 0.69)
					: 1;
				const delta = joinedHands
					? relaxedCurl[name]
					: fitted && name === "Thumb"
						? [-13, 10, -4, 1]
						: [];
				const angle = (i: number) =>
					rad(
						(rest[name][i] ?? 0) + (angles[i] ?? 0) + (delta[i] ?? 0) * relaxed,
					);
				if (name === "Thumb") {
					if (part === "Base")
						return new Quaternion()
							.setFromAxisAngle(curl, angle(0))
							.multiply(new Quaternion().setFromAxisAngle(across, angle(1)));
					return new Quaternion().setFromAxisAngle(
						across,
						angle(part === "Middle" ? 2 : 3),
					);
				}
				const q = new Quaternion().setFromAxisAngle(
					curl,
					angle(part === "Base" ? 0 : part === "Middle" ? 1 : 2),
				);
				if (part === "Base")
					q.premultiply(new Quaternion().setFromAxisAngle(roll, angle(3)));
				return q;
			},
		});
		return bone;
	}
	const thumb = joint("Thumb", "Base", hand, thumbBase);
	const second = joint("Thumb", "Middle", thumb, thumbMiddle);
	joint("Thumb", "Tip", second, thumbTip);
	for (const {
		name,
		base,
		length: [a, b],
	} of fingers) {
		const first = joint(name, "Base", hand, base);
		const middle = joint(
			name,
			"Middle",
			first,
			base.clone().add(new Vector3(0, 0, a)),
		);
		joint(name, "Tip", middle, base.clone().add(new Vector3(0, 0, a + b)));
	}
	return { joints, channels };
}
