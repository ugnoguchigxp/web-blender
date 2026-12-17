// Read the local Eumenes presentation contract at bake time only. Nothing in
// the browser bundle imports another checkout or needs the Cubism runtime.

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { vowels } from "../../../web/src/animation/vowels";

export type Pose = Record<string, number>;
export type Curve = { Target: string; Id: string; Segments: number[] };
type SourceClip = { Meta: { Duration: number }; Curves: Curve[] };
type Motion = {
	key: string;
	label: string;
	group: "emotion" | "motion";
	clip: string;
};

const gestures = {
	warmth: 1,
	joy: 8,
	empathy: 10,
	curiosity: 3,
	surprise: 7,
	enjoyment: 5,
	wry: 1,
	admiration: 6,
	relief: 8,
	shy: 2,
	confusion: 3,
	sadness: 10,
	apologetic: 10,
	worry: 9,
	dislike: 9,
	anger: 4,
} as const;
const states: Record<string, [string, number?]> = {
	neutral: ["待機"],
	listening: ["聞き取り"],
	thinking: ["考え中"],
	speaking: ["発話"],
	curious: ["好奇心", 3],
	distant: ["よそよそしい", 4],
	downcast: ["落ち込み", 10],
	greeting: ["挨拶", 6],
	agreeing: ["うなずき", 1],
	joyful: ["笑顔", 8],
	surprised: ["びっくり", 7],
	shy: ["はにかみ", 2],
	sleepy: ["眠そう"],
};
const ease = (x: number) =>
	(1 - Math.cos(Math.PI * Math.min(1, Math.max(0, x)))) / 2;
const mix = (a: number, b: number, w: number) => a + (b - a) * w;

function cubic(a: number, b: number, c: number, d: number, t: number) {
	const s = 1 - t;
	return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
}

// A motion3 cubic is parametric. Invert its time component before evaluating
// the value; the two handles are not required to be at thirds of the span.
export function readCurve(segments: number[]) {
	if (segments.length < 2 || !segments.every(Number.isFinite))
		throw Error("不正なモーション曲線です。");
	const parts: { start: number; end: number; sample: (t: number) => number }[] =
		[];
	const at = (index: number) => {
		const v = segments[index];
		if (v === undefined) throw Error("モーションの区間を確認してください。");
		return v;
	};
	let i = 2;
	while (i < segments.length) {
		const from = at(i - 2),
			a = at(i - 1),
			kind = at(i);
		i += kind === 1 ? 7 : 3;
		const to = at(i - 2),
			d = at(i - 1);
		if (i > segments.length || to < from || ![0, 1, 2, 3].includes(kind))
			throw Error("モーションの区間を確認してください。");
		const handles = i - 6;
		parts.push({
			start: from,
			end: to,
			sample(t) {
				if (kind === 0) return mix(a, d, (t - from) / (to - from));
				if (kind === 2) return a;
				if (kind === 3) return d;
				let low = 0,
					high = 1;
				for (let step = 0; step < 21; step++) {
					const mid = (low + high) / 2;
					if (cubic(from, at(handles), at(handles + 2), to, mid) < t) low = mid;
					else high = mid;
				}
				return cubic(a, at(handles + 1), at(handles + 3), d, (low + high) / 2);
			},
		});
	}
	return (time: number) => {
		if (time <= at(0)) return at(1);
		const part = parts.find((p) => time < p.end);
		return part ? part.sample(time) : at(segments.length - 1);
	};
}

// The speech preview uses a silent test envelope. Real speech amplitudes can
// override it independently of lip curvature in the viewer.
const syllable = [
	0, 1, 2, 3, 4, 0, 4, 1, 3, 2, 4, 0, 1, 2, 3, 0, 4, 1, 2, 3, 0, 4, 2,
];
function articulation(t: number) {
	const syllables = [
		0.9, 0.45, 0.68, 0.8, 0, 0.7, 0.94, 0.48, 0.68, 0, 0.62, 0.97, 0.4, 0.86,
		0.65, 0, 0, 0.82, 0.74, 0.48, 0.97, 0.67, 0,
	];
	const phase = t * 4.2;
	return (
		0.67 *
		(syllables[Math.floor(phase) % syllables.length] ?? 0) *
		Math.sin(Math.PI * (phase % 1)) ** 1.25
	);
}

export async function performances(root: string, presetsOnly = false) {
	const read = async (name: string) =>
		JSON.parse(await readFile(join(root, name), "utf8"));
	const moduleAt = (path: string) =>
		import(pathToFileURL(resolve(root, path)).href);
	const { createFace, createBlink } = await moduleAt(
		"web/src/domains/avatar/live2d/face.ts",
	);
	const { idleParameters } = await moduleAt(
		"web/src/domains/avatar/live2d/idle.ts",
	);
	const { emotionEmoji } = await moduleAt(
		"web/src/components/domains/conversation/emotionEmoji.ts",
	);
	const { performance } = await read(
		"api/domains/delivery/data/speech-delivery.v1.json",
	);
	const home = "web/public/live2d/hiyori";
	// The public example uses our face, idle and gesture presets alone.
	const motions = presetsOnly
		? {}
		: (await read(join(home, "Hiyori.model3.json"))).FileReferences.Motions;
	const references: {
		File: string;
		FadeInTime?: number;
		FadeOutTime?: number;
	}[] = Object.values(motions).flat() as {
		File: string;
	}[];
	const clips = new Map<
		number,
		{
			duration: number;
			start: number;
			end: number;
			curves: Map<string, (time: number) => number>;
		}
	>();
	for (const ref of references) {
		const id = Number(ref.File.match(/_m(\d+)\.motion3\.json$/)?.[1]);
		if (!id) continue;
		const raw: SourceClip = await read(join(home, ref.File));
		const curves = new Map<string, (time: number) => number>();
		for (const c of raw.Curves)
			if (c.Target === "Parameter") curves.set(c.Id, readCurve(c.Segments));
		clips.set(id, {
			duration: raw.Meta.Duration,
			start: ref.FadeInTime ?? 0.5,
			end: ref.FadeOutTime ?? 0.5,
			curves,
		});
	}
	const cues = [
		...Object.entries(states).map(([key, [label, id]]) => ({
			key,
			label,
			id,
			state: key,
			emotion: undefined,
		})),
		...Object.entries(gestures).map(([key, id]) => ({
			key,
			label: emotionEmoji[key].label,
			id,
			state: performance[key].motion,
			emotion: key,
		})),
	];
	return cues.map(({ key, label, id, state, emotion }, index) => {
		const clipId = presetsOnly ? undefined : id;
		const gesture = clipId ? clips.get(clipId) : null;
		if (clipId && !gesture) throw Error(`モーション ${clipId} がありません。`);
		const group = emotion ? "emotion" : "motion";
		const motion: Motion = { group, key, label, clip: `${group}_${key}` };
		const face = createFace();
		// Seeded intervals keep the same blinks when scrubbing, exporting or replaying.
		let seed = 2468 + index;
		const blink = createBlink(() => {
			seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
			return seed / 4294967296;
		});
		const fps = 30;
		const resting = state === "neutral";
		const frames = Math.ceil(
			(gesture ? gesture.duration + 1.6 : resting ? 15 : 6) * fps,
		);
		const poses: Pose[] = [];
		let previousBlink = 0;
		for (let i = 0; i <= frames; i++) {
			const t = i / fps,
				remaining = (frames - i) / fps;
			const vowel =
				vowels[syllable[Math.floor(t * 4.2) % syllable.length] ?? 0];
			const pressure = state === "speaking" ? articulation(t) : 0;
			const mouth = pressure * (vowel?.opening ?? 1);
			const preset: Pose = face(
				t,
				i === 0 ? 0 : 1 / fps,
				state,
				mouth,
				1,
				emotion,
			);
			const pose: Pose = { ...idleParameters(t), ...preset };
			if (gesture) {
				const w =
					ease(t / gesture.start) *
					ease((gesture.duration + gesture.end - t) / gesture.end);
				for (const [name, curve] of gesture.curves) {
					if (name === "ParamMouthOpenY") continue;
					const base = pose[name] ?? 0;
					pose[name] = mix(base, curve(t), w * (name in preset ? 0.8 : 1));
				}
			}
			// Keep the brow under the fingertips while the hand rests against it.
			if (key === "worry") {
				const touch = ease((t - 0.48) / 0.45) * ease((remaining - 0.48) / 0.42);
				for (const [id, angle] of Object.entries({
					ParamAngleX: -4,
					ParamAngleY: -21,
					ParamAngleZ: 0,
				})) {
					pose[id] = mix(pose[id] ?? 0, angle, touch);
				}
			}
			if (vowel && pressure > 0) pose[vowel.id] = pressure / 0.7;
			const closed = blink(t);
			pose.ParamEyeLOpen = (pose.ParamEyeLOpen ?? 1) * (1 - closed);
			pose.ParamEyeROpen =
				(pose.ParamEyeROpen ?? 1) * (1 - 0.84 * closed - 0.16 * previousBlink);
			previousBlink = closed;
			if (key === "worry") {
				const anticipation = ease(t / 0.23) * ease(remaining / 0.53);
				pose.ParamEyeBallY = mix(pose.ParamEyeBallY ?? 0, -0.62, anticipation);
				pose.ParamAngleY = mix(
					pose.ParamAngleY ?? 0,
					-14,
					ease((t - 0.11) / 0.32) * ease((0.7 - t) / 0.25),
				);
			}
			// Three full breaths. Mirror the signed entry into the tail so the
			// angular velocity as well as the pose agrees across the loop seam.
			const strength = ease(remaining / (resting ? 2.25 : 0.52));
			const entry: Pose = resting ? idleParameters(remaining) : {};
			for (const [k, value] of Object.entries(pose)) {
				if (resting && k === "ParamBreath") continue;
				const eye = k === "ParamEyeLOpen" || k === "ParamEyeROpen";
				const turn =
					k.startsWith("ParamAngle") || k.startsWith("ParamBodyAngle");
				pose[k] =
					mix(eye ? 1 : -(entry[k] ?? 0), value, strength) *
					(resting && turn ? 0.74 : 1);
			}
			poses.push(pose);
		}
		// The eyes acquire a new direction a few frames before the head settles.
		for (const [i, p] of poses.entries()) {
			const next = poses[Math.min(i + 3, frames)];
			const w = ease(i / 7) * ease((frames - i) / 7);
			for (const axis of ["X", "Y"]) {
				const id = `ParamEyeBall${axis}`;
				const delta =
					(next?.[`ParamAngle${axis}`] ?? 0) - (p[`ParamAngle${axis}`] ?? 0);
				p[id] = Math.max(
					-1,
					Math.min(1, mix(p[id] ?? 0, (next?.[id] ?? 0) + delta * 0.023, w)),
				);
			}
		}
		// A short change of drawing can otherwise move a 3D wrist a full hand
		// width in one frame. Filter only the external arm channels, leaving
		// the keyed finger snap and all facial curves at authored resolution.
		const armInputs = new Set(
			poses.flatMap((p) =>
				Object.keys(p).filter((id) => /^Param(Arm|Shoulder|Hand)/.test(id)),
			),
		);
		for (const id of armInputs) {
			const values = poses.map((p) => p[id] ?? 0);
			for (const [i, p] of poses.entries()) {
				let sum = 0,
					weight = 0;
				for (let j = Math.max(0, i - 10); j <= Math.min(i + 10, frames); j++) {
					const w = Math.exp(-(((i - j) / 5.5) ** 2));
					sum += w * (values[j] ?? 0);
					weight += w;
				}
				p[id] = mix(
					values[i] ?? 0,
					sum / weight,
					ease(i / 8) * ease((frames - i) / 8),
				);
			}
		}
		return { motion, poses, fps };
	});
}
