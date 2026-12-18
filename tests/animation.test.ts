import { expect, test } from "bun:test";
import { Quaternion, Vector3 } from "three";
import { armPose, rotationKeys } from "../examples/animation/expressions/arms";
import { fingerAngles } from "../examples/animation/expressions/fingers";
import {
	gesture,
	turn,
	waistRotation,
} from "../examples/animation/expressions/gestures";
import { handSurface } from "../examples/animation/expressions/hand";
import { handFrame } from "../examples/animation/expressions/handMesh";
import { readCurve } from "../examples/animation/expressions/performance";
import { fingerprint, parseProfile } from "../web/src/animation/controls";
import { Playback } from "../web/src/animation/playback";
import { mouthEnvelope } from "../web/src/animation/speech";
import { parseGlb } from "../web/src/glb";
import { animationFixture, cues } from "./animation-fixture";

async function sample(options?: Parameters<typeof animationFixture>[0]) {
	const { bytes, profile } = animationFixture(options);
	const buffer = Uint8Array.from(bytes).buffer;
	const player = new Playback(await parseGlb(buffer));
	const hash = await fingerprint(buffer);
	return { player, profile, hash };
}

test("play, seek, clamp, step, loop and clip changes always sample absolute time", async () => {
	const { player: p } = await sample();
	expect(p.clips.length).toBe(2);
	expect(p.playing).toBe(false);
	p.speed = 2;
	p.toggle();
	p.advance(0.125);
	expect(p.time).toBe(0.25);
	expect(p.controls[0]?.read()).toBeCloseTo(0.25);
	p.seek(0.5);
	p.advance(1);
	expect(p.time).toBe(0.5);
	p.seek(p.time + 1 / p.fps);
	expect(p.time).toBeCloseTo(13 / 24);
	p.toggle();
	p.advance(0.5);
	expect(p.playing).toBe(false);
	expect(p.time).toBe(1);
	expect(p.controls[0]?.read()).toBe(1);
	p.toggle();
	expect(p.time).toBe(0);
	p.loop = true;
	p.advance(1.25);
	expect(p.time).toBe(0.5);
	p.select(1);
	expect(p.playing).toBe(false);
	expect(p.speed).toBe(1);
	expect(p.loop).toBe(false);
	expect(p.time).toBe(0);
	expect(p.gltf.scene.getObjectByName("Pivot")?.rotation.y).toBeCloseTo(0);
	p.dispose();
});

test("manual overrides are independent and restored exactly without accumulating drift", async () => {
	const { player: p, profile, hash } = await sample();
	p.seek(0.25);
	p.setProfile(parseProfile(profile, hash));
	const [turn, open] = p.controls;
	if (!turn || !open) throw Error("missing controls");
	for (let i = 0; i < 10; i++) {
		p.toggle();
		p.setManual(true);
		expect(p.playing).toBe(false);
		expect(turn.read()).toBeCloseTo(7.5);
		expect(open.read()).toBeCloseTo(0.75);
		turn.write(-50);
		expect(turn.read()).toBeCloseTo(-30);
		expect(open.read()).toBeCloseTo(0.75);
		open.write(0.2);
		p.seek(0);
		p.advance(1);
		expect(open.read()).toBeCloseTo(0.2);
		expect(turn.read()).toBeCloseTo(-30);
		p.resetPose();
		expect(turn.read()).toBeCloseTo(7.5);
		turn.write(25);
		p.setManual(false);
		expect(turn.read()).toBeCloseTo(7.5);
		expect(p.time).toBe(0.25);
	}
});

test("profile checks protect the current pose against incorrect inputs and targets", async () => {
	const { player: p, profile, hash } = await sample();
	p.seek(0.5);
	expect(() => parseProfile(profile, "x")).toThrow("一致しません");
	expect(
		parseProfile({ ...profile, portraitHeight: 0.297 }, hash).portraitHeight,
	).toBe(0.297);
	expect(() => parseProfile({ ...profile, portraitHeight: 0 }, hash)).toThrow();
	const first = profile.inputs[0];
	expect(() =>
		parseProfile({ ...profile, inputs: [first, first] }, hash),
	).toThrow();
	expect(() =>
		parseProfile({ ...profile, inputs: [{ ...first, range: [1, 1] }] }, hash),
	).toThrow();
	const parsed = parseProfile(profile, hash);
	const target = parsed.inputs[0]?.targets[0];
	if (!target) throw Error("missing target");
	target.node = 17;
	expect(() => p.setProfile(parsed)).toThrow("ノード");
	expect(p.controls[0]?.read()).toBeCloseTo(0.5);
	expect(p.profile).toBeUndefined();
});

test("morph only, clip only and static GLBs expose only supported operations", async () => {
	const { player: manual } = await sample({ animate: false });
	expect(manual.manual).toBe(true);
	manual.controls[0]?.write(0.7);
	manual.resetPose();
	expect(manual.controls[0]?.read()).toBe(0);
	const { player: clip } = await sample({ morph: false });
	expect(clip.controls).toHaveLength(0);
	expect(clip.duration).toBe(1);
	const { player: still } = await sample({ morph: false, animate: false });
	expect(still.manual).toBe(false);
	expect(still.duration).toBe(0);
});

test("invalid or externally referenced files are rejected before playback", async () => {
	await expect(parseGlb(new ArrayBuffer(0))).rejects.toThrow("GLB 2.0");
	await expect(sample({ external: true })).rejects.toThrow("外部参照");
});

test("missing required GLB extensions have a readable error", async () => {
	for (const name of [
		"VENDOR_unknown",
		"KHR_draco_mesh_compression",
		"KHR_texture_basisu",
	]) {
		await expect(
			sample({ extension: { name, required: true } }),
		).rejects.toThrow(`未対応の拡張が必要です（${name}）`);
	}
	const { player } = await sample({
		extension: { name: "VENDOR_unknown", required: false },
	});
	expect(player.clips).toHaveLength(2);
});

test("an optional local example reconstructs the same GLB and detects modified data", async () => {
	const { packExample } = await import("../examples/animation/prepare");
	const { unpackExample } = await import("../web/src/animation/example");
	const { bytes } = animationFixture({ animate: false });
	const { bytes: target } = animationFixture();
	const pack = packExample(bytes, target, "demo.glb", "test");
	const base = Uint8Array.from(bytes).buffer;
	expect(Buffer.from(await unpackExample(base, pack))).toEqual(target);
	const { compression, data, ...legacy } = pack;
	expect(compression).toBe("zstd");
	const uncompressed = Bun.zstdDecompressSync(Buffer.from(data, "base64"));
	const gzip = Buffer.from(
		Bun.gzipSync(Uint8Array.from(uncompressed)),
	).toString("base64");
	expect(
		Buffer.from(await unpackExample(base, { ...legacy, data: gzip })),
	).toEqual(target);
	await expect(
		unpackExample(base, { ...pack, sha256: "invalid" }),
	).rejects.toThrow("一致しません");
});

test("idle repeats, holds on pause and resumes after a single expression at independent strength", async () => {
	const { player: p, profile, hash } = await sample();
	p.setProfile(parseProfile({ ...profile, motions: cues }, hash));
	const [turn, open] = p.controls;
	if (!turn || !open) throw Error("missing controls");
	p.setIdle(true);
	p.advance(0.6);
	expect(turn.read()).toBeCloseTo(18);
	p.advance(0.6);
	expect(p.playing).toBe(true);
	expect(p.time).toBeCloseTo(0.2);
	p.setIntensity(0.5);
	expect(turn.read()).toBeCloseTo(3);
	p.trigger(1);
	expect(turn.read()).toBeCloseTo(3);
	expect(open.read()).toBeCloseTo(0.9);
	p.advance(0.25);
	expect(turn.read()).toBeCloseTo(1.5);
	const held = open.read();
	p.trigger(1);
	expect(turn.read()).toBeCloseTo(1.5);
	expect(open.read()).toBeCloseTo(held);
	p.advance(0.6);
	p.setIntensity(0.25);
	expect(turn.read()).toBeCloseTo(0);
	expect(open.read()).toBeCloseTo(0.85);
	p.advance(0.5);
	expect(p.motion).toEqual(p.idle);
	expect(p.intensity).toBe(0.5);
	expect(p.time).toBeCloseTo(0.1);
	p.advance(0.5);
	expect(turn.read()).toBeCloseTo(9);
	p.toggle();
	p.advance(2);
	expect(turn.read()).toBeCloseTo(9);
	p.setIdle(false);
	expect(p.playing).toBe(false);
	expect(turn.read()).toBeCloseTo(0);
	p.trigger(1);
	expect(p.intensity).toBe(0.25);
	p.advance(1.1);
	expect(p.playing).toBe(false);
	expect(p.index).toBe(1);
	p.setIdle(true);
	p.trigger(1);
	p.loop = true;
	p.advance(1.2);
	expect(p.index).toBe(1);
	p.seek(0.8);
	p.advance(3);
	expect(p.time).toBe(0.8);
	p.dispose();
});

test("unavailable and duplicate clips cannot replace a valid motion profile", async () => {
	const { player: p, profile, hash } = await sample();
	p.setProfile(parseProfile({ ...profile, motions: cues }, hash));
	p.setIdle(true);
	for (const clip of ["missing", "Turn"]) {
		const motions = [cues[0], { ...cues[1], clip }];
		expect(() =>
			p.setProfile(parseProfile({ ...profile, motions }, hash)),
		).toThrow();
		expect(p.playing).toBe(true);
		expect(p.motions).toHaveLength(2);
	}
	p.setProfile(parseProfile(profile, hash));
	expect(p.idle).toBeUndefined();
	expect(p.autoIdle).toBe(false);
});

test("motion curves use authored time handles, linear segments and stepped sections", () => {
	const curve = readCurve([0, 2, 0, 1, 4, 2, 2, 6, 3, 3, 8]);
	expect([-0.1, 0.5, 1.5, 2.5, 4].map(curve)).toEqual([2, 3, 4, 8, 8]);
	// x(t) = t^3 and y(t) = t. An eighth of a second is halfway up.
	const cubic = readCurve([0, 0, 1, 0, 1 / 3, 0, 2 / 3, 1, 1]);
	expect(cubic(0.125)).toBeCloseTo(0.5, 5);
	expect(() => readCurve([0, 0, 1, 0.2, 0.4])).toThrow();
	expect(() => readCurve([0, 0, 4, 1, 1])).toThrow();
});

test("speech gates quiet samples, opens faster than it closes and caps the aperture", () => {
	const quiet = new Float32Array([0.007, -0.007]);
	const loud = new Float32Array([0.55, -0.55]);
	expect(mouthEnvelope(quiet, 0, 0.1)).toBe(0);
	const open = mouthEnvelope(loud, 0, 0.035);
	expect(open).toBeCloseTo(0.7 * (1 - Math.exp(-1)), 5);
	expect(mouthEnvelope(quiet, open, 0.08)).toBeCloseTo(open * Math.exp(-1), 5);
	expect(mouthEnvelope(loud, 0.7, 0.1)).toBe(0.7);
	let last = open;
	for (let i = 0; i < 8; i++) last = mouthEnvelope(quiet, last, 0.1);
	expect(last).toBe(0);
});

test("the wave leads with the right arm, idle keeps both arms moving, and reduced keys preserve gestures", () => {
	for (const side of ["L", "R"] as const) {
		const start = armPose({}, "neutral", 0, 15, side);
		const idle = armPose({ ParamBreath: 0.8 }, "neutral", 2.5, 15, side);
		const end = armPose({}, "neutral", 15, 15, side);
		expect(idle.fore.angleTo(start.fore)).toBeGreaterThan(0.02);
		expect(idle.upper.angleTo(start.upper)).toBeLessThan(0.04);
		expect(end.fore.angleTo(start.fore)).toBeLessThan(0.0001);
		const wave = Array.from({ length: 211 }, (_, i) =>
			armPose({}, "greeting", i / 30, 7, side),
		);
		const peak = wave[75];
		if (!peak) throw Error("missing wave");
		expect(peak.fore.angleTo(start.fore) > 1.5).toBe(side === "R");
		const values = wave.map((v) => v.hand);
		const frames = rotationKeys(values);
		expect(frames.length).toBeLessThan(values.length);
		expect(frames[0]).toBe(0);
		expect(frames.at(-1)).toBe(210);
		for (const [i, b] of frames.entries()) {
			const a = frames[i - 1];
			if (a === undefined) continue;
			const x = values[a],
				y = values[b];
			if (!x || !y) throw Error("missing key");
			for (let k = a + 1; k < b; k++) {
				const original = values[k];
				if (!original) throw Error("missing sample");
				const interpolated = x.clone().slerp(y, (k - a) / (b - a));
				expect(interpolated.angleTo(original)).toBeLessThanOrEqual(
					(0.02 * Math.PI) / 180,
				);
			}
		}
	}
});

// Evaluate the actual bind offsets (mm) in the torso frame. Testing joint
// angles alone can miss a reversed wrist, a misplaced elbow or an open X.
function gesturePoints(key: string, side: "R" | "L", t = 1.7) {
	const right = side === "R";
	const pose = armPose({}, key, t, 6, side);
	const shoulder = new Quaternion()
		.setFromAxisAngle(new Vector3(0, 1, 0), -turn)
		.multiply(pose.shoulder);
	const upper = shoulder.clone().multiply(pose.upper);
	const fore = upper.clone().multiply(pose.fore);
	const clavicle = right
		? new Vector3(-19.9, 197.4, 0)
		: new Vector3(22.5, 195.5, 0);
	const arm = right
		? new Vector3(-29.296, -10.507, 0.2)
		: new Vector3(28.246, -13.07, 0.2);
	const elbow = right
		? new Vector3(-15.373, -61.977, -8)
		: new Vector3(9.802, -63.099, -8);
	const wrist = right
		? new Vector3(-6.805, -76.373, 21.4)
		: new Vector3(-0.011, -76.675, 21.4);
	arm.applyQuaternion(shoulder).add(clavicle);
	elbow.applyQuaternion(upper).add(arm);
	wrist.applyQuaternion(fore).add(elbow);
	const rotation = fore.clone().multiply(pose.hand);
	// In the sculpt the right hand is mirrored, then rotated with the arm.
	function axis(x: number, y: number, z: number) {
		return new Vector3(x, y, z)
			.applyAxisAngle(new Vector3(0, 0, 1), (31 * Math.PI) / 180)
			.multiply(new Vector3(right ? -1 : 1, 1, 1))
			.applyAxisAngle(new Vector3(0, 1, 0), (-2.55 * Math.PI) / 180)
			.applyAxisAngle(new Vector3(1, 0, 0), Math.PI / 2)
			.applyQuaternion(rotation);
	}
	return {
		elbow,
		wrist,
		back: axis(1, 0, 0),
		radial: axis(0, 1, 0),
		fingers: axis(0, 0, 1),
	};
}

test("folded arms, a high X, a shrug and a light apology have distinct silhouettes", () => {
	for (const key of ["thinking", "admiration"]) {
		const r = gesturePoints(key, "R"),
			l = gesturePoints(key, "L");
		expect(r.wrist.x).toBeGreaterThan(25);
		expect(l.wrist.x).toBeLessThan(-25);
		expect(l.wrist.y - r.wrist.y).toBeGreaterThan(30);
		expect(Math.abs(l.wrist.y - l.elbow.y)).toBeLessThan(20);
	}
	const r = gesturePoints("dislike", "R"),
		l = gesturePoints("dislike", "L");
	expect(l.wrist.x).toBeLessThan(-10);
	expect(r.wrist.x).toBeGreaterThan(10);
	expect(r.wrist.z - l.wrist.z).toBeGreaterThan(30);
	for (const side of ["L", "R"] as const) {
		const x = gesturePoints("dislike", side);
		expect(x.wrist.y - x.elbow.y).toBeGreaterThan(36);
		const shrug = gesturePoints("wry", side);
		expect(shrug.wrist.y).toBeGreaterThan(205);
		expect(Math.abs(shrug.wrist.x)).toBeGreaterThan(90);
	}
	const left = gesturePoints("apologetic", "L").wrist;
	const right = gesturePoints("apologetic", "R").wrist;
	expect(Math.abs(left.y - right.y)).toBeLessThan(0.1);
	expect(left.distanceTo(right)).toBeCloseTo(21.76, 1);
	expect(gesturePoints("worry", "R").wrist.y).toBeGreaterThan(250);
});

test("the deep bend and finger actions return to rest independently", () => {
	const identity = new Quaternion();
	const degrees = (key: string, t: number) =>
		(waistRotation(key, t, 5.8).angleTo(identity) * 180) / Math.PI;
	expect(degrees("downcast", 2.5)).toBeCloseTo(68);
	expect(degrees("apologetic", 2.5)).toBeCloseTo(12);
	const before = fingerAngles("joy", "Middle", 1.16, 3.7);
	const after = fingerAngles("joy", "Middle", 1.3, 3.7);
	expect(after[0] - before[0]).toBeGreaterThan(50);
	expect(fingerAngles("curiosity", "Thumb", 1, 5.83)[1]).toBeLessThan(-50);
	expect(fingerAngles("curiosity", "Index", 1, 5.83)[0]).toBeGreaterThan(60);
	for (const key of [
		"thinking",
		"admiration",
		"curiosity",
		"joy",
		"wry",
		"dislike",
		"worry",
		"apologetic",
		"downcast",
	]) {
		for (const t of [0, 5.8]) {
			expect(degrees(key, t)).toBeCloseTo(0);
			for (const side of ["L", "R"] as const) {
				const pose = gesture(key, t, 5.8, side);
				if (!pose) continue;
				for (const q of [pose.upper, pose.fore, pose.hand])
					expect(q.angleTo(identity)).toBeCloseTo(0);
			}
			for (const digit of [
				"Index",
				"Middle",
				"Thumb",
				"Ring",
				"Pinky",
			] as const)
				expect(Math.hypot(...fingerAngles(key, digit, t, 5.8))).toBe(0);
		}
	}
});

test("worry turns the palm toward the forehead and the thumb toward the temple", () => {
	for (const time of [1, 1.4, 1.9, 2.1]) {
		const pose = gesturePoints("worry", "R", time);
		expect(pose.back.z).toBeGreaterThan(0.95);
		expect(pose.radial.y).toBeGreaterThan(0.85);
		expect(pose.fingers.x).toBeGreaterThan(0.86);
		expect(pose.wrist.x).toBeLessThan(-20);
	}
	const thumb = gesturePoints("curiosity", "R", 1.25);
	expect(thumb.radial.y).toBeGreaterThan(0.99);
	expect(thumb.wrist.y).toBeGreaterThan(170);
});

test("the fitted hand lines up with the cuff and keeps the middle finger longest", () => {
	const { points, faces } = handSurface(true);
	const frame = handFrame(true);
	const wrist = new Vector3().applyMatrix4(frame);
	expect(wrist.toArray()).toEqual([333, 46, 1366]);
	const extent = (part: string) =>
		Math.max(
			...faces
				.filter((f) => f.part === part)
				.flatMap((f) => f.loop)
				.map((i) => {
					const v = points[i];
					if (!v) throw Error("missing vertex");
					return (v.p.clone().applyMatrix4(frame).z - wrist.z) * 0.2;
				}),
		);
	const middle = extent("Middle");
	expect(middle).toBeGreaterThan(50);
	expect(middle).toBeLessThan(54);
	for (const name of ["Index", "Ring"]) {
		expect(extent(name)).toBeLessThan(middle);
		expect(extent(name)).toBeGreaterThan(extent("Pinky"));
	}
	expect(extent("Thumbs")).toBeLessThan(extent("Pinky"));
});

test.each([false, true])(
	"continuous skin across five webbed roots and five separate nail plates (joined %j)",
	(joined) => {
		const { points, faces } = handSurface(joined, joined);
		const edges = new Set<number>(),
			roots = new Map<number, number>();
		const nails = new Set<string>();
		const palm = new Set<number>(),
			digits = new Set<number>();
		const root = (i: number): number => {
			const parent = roots.get(i);
			if (parent === undefined || parent === i) return i;
			const top = root(parent);
			roots.set(i, top);
			return top;
		};
		for (const { part, loop } of faces) {
			const nail = /nails$/i.test(part);
			if (nail) nails.add(part);
			for (const [j, i] of loop.entries()) {
				const next = loop[(j + 1) % loop.length];
				if (next === undefined) throw Error("missing edge");
				roots.set(root(i), root(next));
				edges.add(i * points.length + next);
				if (part === "Palms") palm.add(i);
				else if (!nail) digits.add(i);
			}
		}
		const sides = [...edges];
		expect(sides.length).toBe(faces.length * 4);
		expect(
			sides.every((k) =>
				edges.has(
					(k % points.length) * points.length + Math.floor(k / points.length),
				),
			),
		).toBe(true);
		expect(nails.size).toBe(5);
		expect(new Set([...palm, ...digits].map(root)).size).toBe(1);
		expect(new Set(sides.map((k) => root(k % points.length))).size).toBe(6);
		expect(
			points.every(
				({ p, skin }) =>
					Number.isFinite(p.lengthSq()) &&
					Math.abs(Object.values(skin).reduce((total, w) => total + w, 0) - 1) <
						1e-6,
			),
		).toBe(true);
	},
);

test("the relaxed fingers clear their neighbours between the webs and the nail beds", () => {
	const { points, faces } = handSurface(true, true);
	const ranges = ["Pinky", "Ring", "Middle", "Index"].map((name) => {
		const across = faces
			.filter((face) => face.part === name)
			.flatMap((face) => face.loop)
			.flatMap((i) => {
				const p = points[i]?.p;
				return p ? [p] : [];
			})
			.filter((p) => p.z > 24 && p.z < 32)
			.map((p) => p.y);
		expect(across.length).toBeGreaterThan(0);
		return [Math.min(...across), Math.max(...across)] as const;
	});
	for (const [i, [left]] of ranges.slice(1).entries()) {
		const previous = ranges[i];
		if (!previous) throw Error("missing adjacent finger");
		expect(left).toBeGreaterThan(previous[1]);
	}
});

test("face strength never attenuates a gesture and an idle transition retains its trajectory", async () => {
	const { player: p, profile, hash } = await sample();
	const mapping = parseProfile(
		{
			...profile,
			expressionNodes: [1],
			motions: [
				{ group: "motion", key: "neutral", label: "待機", clip: "Blink" },
				{ group: "emotion", key: "joy", label: "喜び", clip: "Turn" },
			],
		},
		hash,
	);
	p.setProfile(mapping);
	p.select(1);
	p.setIntensity(0.35);
	p.seek(0.4);
	p.trigger(0);
	expect(p.hasGesture).toBeTrue();
	const [angle, eye] = p.controls;
	if (!angle || !eye) throw Error("Missing controls");
	expect(eye.read()).toBeCloseTo(0.86);
	p.advance(0.25);
	expect(angle.read()).toBeCloseTo(7.5);
	p.advance(0.35);
	p.setIntensity(0.5);
	expect(angle.read()).toBeCloseTo(18);
	expect(eye.read()).toBeCloseTo(0.7);
	p.setGesture(0.25);
	expect(angle.read()).toBeCloseTo(4.5);
	expect(eye.read()).toBeCloseTo(0.7);
	p.setTransitionSeconds(0);
	p.trigger(1);
	expect(angle.read()).toBeCloseTo(0);
	expect(p.intensity).toBe(0.35);
	expect(p.hasGesture).toBeFalse();
	p.setTransitionSeconds(0.2);
	p.trigger(0);
	p.advance(0.2);
	expect(angle.read()).toBeCloseTo(1.5);
	p.setManual(true);
	p.setGesture(0.75);
	expect(p.gesture).toBe(0.25);
	p.setManual(false);
	p.setProfile(mapping);
	expect(angle.read()).toBeCloseTo(1.5);
	expect(() => p.setProfile({ ...mapping, expressionNodes: [1000] })).toThrow(
		"ノード",
	);
	expect(angle.read()).toBeCloseTo(1.5);
	p.dispose();
});

test("forearm twist and two-link IK preserve wrist position and palm orientation", async () => {
	const { articulatedArm, endpoint } = await import(
		"../examples/animation/expressions/kinematics"
	);
	const links = {
		upper: new Vector3(-0.029296, -0.010507, 0.0002),
		fore: new Vector3(-0.015373, -0.061977, -0.008),
		hand: new Vector3(-0.006805, -0.076373, 0.0214),
	};
	for (const key of ["worry", "apologetic"]) {
		const sample = (t: number) => armPose({}, key, t, 5.8, "R");
		const ref = sample(1.6);
		const a = articulatedArm(sample, links, "R", key, 1.6, 5.8);
		expect(endpoint(a, links).distanceTo(endpoint(ref, links))).toBeLessThan(
			1e-6,
		);
		const target = ref.shoulder
			.clone()
			.multiply(ref.upper)
			.multiply(ref.fore)
			.multiply(ref.hand);
		const pose = a.shoulder
			.clone()
			.multiply(a.upper)
			.multiply(a.fore)
			.multiply(a.roll)
			.multiply(a.distal)
			.multiply(a.hand);
		expect(pose.angleTo(target)).toBeLessThan(0.00001);
		expect(a.hand.angleTo(new Quaternion())).toBeLessThan(Math.PI / 3);
		expect(
			links.hand.clone().applyQuaternion(a.roll).distanceTo(links.hand),
		).toBeLessThan(1e-7);
		expect(a.elbow.angleTo(new Quaternion())).toBeCloseTo(a.bend / 2, 6);
	}
});

test("estimated vowel mixture rejects silence and distinguishes five resonance pairs", async () => {
	const { vowels, vowelWeights } = await import("../web/src/animation/vowels");
	const bins = new Float32Array(512).fill(-Infinity);
	expect(vowelWeights(bins, 40)).toEqual([0, 0, 0, 0, 0]);
	expect(vowelWeights(bins.fill(-26), 40).every((w) => w < 0.01)).toBeTrue();
	for (const [i, v] of vowels.entries()) {
		bins.fill(-95);
		bins[Math.round(v.f1 / 40)] = -13;
		bins[Math.round(v.f2 / 40)] = -22;
		const mix = vowelWeights(bins, 40);
		expect(mix.indexOf(Math.max(...mix))).toBe(i);
		expect(mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
	}
});
