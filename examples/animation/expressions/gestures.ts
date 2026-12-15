import { Euler, MathUtils, Quaternion, Vector3 } from "three";

const rad = MathUtils.degToRad;
const smooth = MathUtils.smoothstep;
export const turn = rad(33);
const forwardBend = new Vector3(Math.cos(turn), 0, -Math.sin(turn));
type Side = "L" | "R";

// Poses are in the suit's local basis, in degrees. The sculpt is asymmetric,
// so matching the hands in space needs slightly different angles on each side.
type Angles = [
	reach: number,
	shrug: number,
	lift: number,
	spread: number,
	twist: number,
	bend: number,
	wristX: number,
	wristY: number,
	wristZ: number,
];
type Pair = Record<Side, Angles>;
const folded: Pair = {
	R: [19.14, -5.69, 22.04, 10.96, -78.17, 63.13, -58.64, -51.71, -19.02],
	L: [15.79, 1.63, 53.64, 4.5, -70.98, 72.98, -18.35, 53.63, -14.26],
};
const crossed: Pair = {
	R: [32, 2, 51.69, 13.98, -19.14, 63.66, -25.34, -71.46, 14.98],
	L: [22, 2, 43.9, -7.3, -48.3, 88.5, -17.7, 63, 0.3],
};
const together: Pair = {
	R: [14.347, -3.158, 18.773, -5.145, -34.372, 97.371, -53.143, 21.322, 6.142],
	L: [14.388, -3.171, 26.784, -1.86, -26.028, 94.758, -49.774, -11.869, 0.858],
};
const palmsUp: Pair = {
	R: [5, 7, 32.4, 23.7, 49.8, 105.6, -44, -49.4, -49.5],
	L: [5, 7, 30.7, 33.7, 62.8, 102.8, -41.5, 59.2, 55.9],
};

function hold(
	t: number,
	remaining: number,
	enter: number,
	leave = enter,
	delay = 0,
) {
	return smooth(t, delay, enter) * smooth(remaining, delay, leave);
}
export function bow(key: string, t: number, duration: number) {
	const left = duration - t;
	switch (key) {
		case "downcast":
			return (
				63 * hold(t, left, 1.42, 1.52, 0.1) +
				5 * hold(t, left, 2.15, 1.77, 0.73)
			);
		case "apologetic":
			return 12 * hold(t, left, 1.75, 1.9, 0.7);
		case "admiration":
			return 5 * hold(t, left, 1.4, 1.6) + 4 * hold(t, left, 2.6, 2.1, 1.7);
		case "worry":
			return 6 * hold(t, left, 0.97, 0.96);
		default:
			return 0;
	}
}
export function waistRotation(key: string, t: number, duration: number) {
	return new Quaternion().setFromAxisAngle(
		forwardBend,
		rad(bow(key, t, duration)),
	);
}

function joints(side: Side, angles: Angles, amount: number, arc = 0) {
	const sign = side === "L" ? 1 : -1;
	const [reach, shrug, lift, spread, twist, bend, wx, wy, wz] = angles;
	const angle = (v: number) => rad(v * amount);
	return {
		shoulder: new Quaternion().setFromEuler(
			new Euler(0, turn - sign * angle(reach), sign * angle(shrug), "YXZ"),
		),
		upper: new Quaternion().setFromEuler(
			new Euler(
				-angle(lift) - rad(arc),
				sign * angle(twist),
				sign * angle(spread),
				"ZXY",
			),
		),
		fore: new Quaternion().setFromEuler(new Euler(-angle(bend), 0, 0)),
		hand: new Quaternion().setFromEuler(
			new Euler(angle(wx), angle(wy), angle(wz)),
		),
	};
}

export function gesture(key: string, t: number, duration: number, side: Side) {
	const left = duration - t;
	const right = side === "R";
	switch (key) {
		case "thinking":
		case "admiration": {
			// Place the lower forearm first. Lift the other over it on the
			// way in, then unfold in reverse without crossing the jacket.
			const w = hold(
				t,
				left,
				right ? 1.03 : 1.42,
				right ? 1.12 : 1.54,
				right ? 0 : 0.14,
			);
			return joints(
				side,
				folded[side],
				w,
				(right ? 15 : 23) * Math.sin(w * Math.PI),
			);
		}
		case "dislike": {
			const w = hold(t, left, 0.88, 0.92);
			return joints(
				side,
				crossed[side],
				w,
				(right ? 19 : 6) * Math.sin(w * Math.PI),
			);
		}
		case "apologetic": {
			const w = hold(t, left, 1.07, 1.15);
			return joints(side, together[side], w, 9 * Math.sin(w * Math.PI));
		}
		case "wry": {
			const w = hold(t, left, right ? 1.15 : 1.32, 1.32);
			const angles: Angles = [...palmsUp[side]];
			angles[1] += 1.3 * Math.sin(t * 3.7);
			angles[5] += 2.2 * Math.sin(t * 3 + (right ? 0 : 0.6));
			angles[8] += 4 * Math.sin(t * 3.6);
			return joints(side, angles, w);
		}
		case "worry": {
			if (!right) return;
			const w = hold(t, left, 0.96, 0.9);
			return joints(
				side,
				[
					7.025, 15.163, 89.984, 36.068, 13.699, 97.299, -23.683, -135.885,
					-42.824,
				],
				w,
				6 * Math.sin(w * Math.PI),
			);
		}
		case "downcast": {
			// Gravity keeps the arms hanging while the waist folds forward.
			const tilt = bow(key, t, duration);
			const sag = hold(t, left, 1.52, 1.55);
			const swing = hold(t, left, 1.72, 1.31) * Math.sin(5 * (t - 1.4)) * 3;
			return joints(
				side,
				[
					0,
					-4 * sag,
					tilt - 3 * sag + swing,
					2 * sag,
					-6 * sag,
					4 * sag,
					12 * sag,
					0,
					0,
				],
				1,
			);
		}
		case "joy": {
			if (!right)
				return joints(
					side,
					[0, 3, 5, 7, -10, 14, 0, 0, 0],
					hold(t, left, 0.89, 1.03),
				);
			const flick = smooth(t, 1.18, 1.29) * (1 - smooth(t, 1.29, 1.67));
			return joints(
				side,
				[
					10,
					1,
					48.6 - 9 * flick,
					9.8,
					11.2,
					118.6 - 12 * flick,
					-9 + 12 * flick,
					28 + 23 * flick,
					10 - 15 * flick,
				],
				hold(t, left, 0.9, 1.26),
			);
		}
		case "curiosity":
			if (right)
				return joints(
					side,
					[
						2.004, -1.946, 20.53, 13.128, -10.282, 91.823, 3.884, -44.451,
						-24.186,
					],
					hold(t, left, 0.85, 1.1),
				);
			return;
	}
}
