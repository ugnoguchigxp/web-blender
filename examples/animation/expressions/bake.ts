import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Euler, MathUtils, Quaternion } from "three";
import type { Profile } from "../../../web/src/animation/controls";
import { armRig } from "./arms";
import { type Shape, shapeKeys } from "./geometry";
import { type Clip, editRig, required, sha256 } from "./glb";
import { type Pose, performances } from "./performance";

const [rig, checkout, dest, mode] = process.argv.slice(2);
if (!rig || !checkout || !dest || (mode && mode !== "--presets-only"))
	throw Error(
		"bun examples/animation/expressions/bake.ts 基本リグ.glb ../eumenes 出力先 [--presets-only]",
	);
const packed = editRig(rig);
const { doc, floats, add, build } = packed;
const cues = await performances(checkout, mode === "--presets-only");
const skin = required(doc.skins[0]);
const scene = required(doc.scenes[doc.scene]);
const [chest, neck, head] = skin.joints as [number, number, number];
const root = doc.nodes.push({ name: "Root_JNT", children: [chest] }) - 1;
skin.skeleton = root;
skin.joints.push(root);
scene.nodes[scene.nodes.indexOf(chest)] = root;
const base = required(doc.animations[0]);
type Input = Profile["inputs"][number];
const controls = new Map<string, Input>();
const faces: { node: number; keys: Shape[]; offset: number }[] = [];
// Blender clamps animated shape keys to [0, 1] on glTF import. Encode
// signed deformations as opposing pairs so the same facial pose survives.
const bipolar = (key: Shape) => Math.min(...key.weights) < 0;
const transform = [
	{
		id: "ParamAngleX",
		label: "顔の左右",
		axis: "Y",
		nodes: [neck, head],
		limit: 30,
		scale: 0.21,
	},
	{
		id: "ParamAngleY",
		label: "顔の上下",
		axis: "X",
		nodes: [neck, head],
		limit: 30,
		scale: -0.16,
	},
	{
		id: "ParamAngleZ",
		label: "首の傾き",
		axis: "Z",
		nodes: [neck, head],
		limit: 30,
		scale: 0.147,
	},
	{
		id: "ParamBodyAngleX",
		label: "上体の左右",
		axis: "Y",
		nodes: [chest],
		limit: 10,
		scale: 0.38,
	},
	{
		id: "ParamBodyAngleY",
		label: "上体の前後",
		axis: "X",
		nodes: [chest],
		limit: 10,
		scale: -0.22,
	},
	{
		id: "ParamBodyAngleZ",
		label: "上体の傾き",
		axis: "Z",
		nodes: [chest],
		limit: 10,
		scale: 0.25,
	},
] as const;
for (const { id, label, axis, nodes, limit, scale } of transform)
	controls.set(id, {
		id,
		label,
		range: [-limit, limit],
		default: 0,
		targets: nodes.map((node) => ({
			node,
			name: required(doc.nodes[node]).name,
			axis,
			degrees: [-limit * scale, limit * scale],
		})),
	});
const arms = armRig(packed, chest, controls);
for (const [node, n] of doc.nodes.entries()) {
	if (n.mesh === undefined) continue;
	const m = required(doc.meshes[n.mesh]),
		primitive = required(m.primitives[0]),
		a = primitive.attributes;
	const points = floats(required(a.POSITION));
	if (arms.bind(node, n.name, points, primitive)) continue;
	const keys = shapeKeys(n.name, points, packed.fitted);
	if (!keys.length) continue;
	const offset = primitive.targets?.length ?? 0;
	const colors = keys.some((k) => k.colors);
	if (colors)
		a.COLOR_0 = add(
			new Float32Array((points.length / 3) * 4).fill(1),
			"VEC4",
			true,
		);
	primitive.targets ??= [];
	m.extras ??= { targetNames: [] };
	m.weights ??= [];
	const { targets } = primitive;
	const {
		weights: defaults,
		extras: { targetNames },
	} = m;
	for (const k of keys) {
		const { id, label, range, rest, weights } = k;
		function append(negative: boolean) {
			const delta = (values: Float32Array) =>
				negative ? values.map((v) => (v === 0 ? 0 : -v)) : values;
			const target = {
				POSITION: add(delta(k.positions), "VEC3", true, true),
				...(colors
					? {
							COLOR_0: add(
								k.colors
									? delta(k.colors)
									: new Float32Array((points.length / 3) * 4),
								"VEC4",
								true,
							),
						}
					: {}),
			};
			targetNames.push(negative ? `${id}_negative` : id);
			defaults.push(0);
			return targets.push(target) - 1;
		}
		const morph = append(false);
		const negativeMorph = bipolar(k) ? append(true) : undefined;
		const input: Input = controls.get(id) ?? {
			id,
			label,
			range,
			default: rest,
			targets: [],
		};
		input.targets.push({
			node,
			name: n.name,
			morph,
			negativeMorph,
			targetName: id,
			weights,
		});
		controls.set(id, input);
	}
	faces.push({ node, keys, offset });
	// The original one-second animation still owns index zero of the two lids.
	const track = base.channels.find(
		(c) => c.target.node === node && c.target.path === "weights",
	);
	if (track) {
		const sampler = required(base.samplers[track.sampler]);
		const original = floats(sampler.output);
		const count = m.weights.length;
		const extended = new Float32Array(original.length * count);
		original.forEach((weight, i) => {
			extended[i * count] = weight;
		});
		sampler.output = add(extended, "SCALAR");
	}
}

const q = new Quaternion(),
	euler = new Euler();
function rotation(p: Pose, node: number) {
	euler.set(0, 0, 0);
	for (const t of transform) {
		if (!t.nodes.some((v) => v === node)) continue;
		const angle = MathUtils.clamp(p[t.id] ?? 0, -t.limit, t.limit);
		euler[t.axis.toLowerCase() as "x" | "y" | "z"] = MathUtils.degToRad(
			angle * t.scale,
		);
	}
	return q.setFromEuler(euler).toArray();
}
const animations = cues.map(({ motion, poses, fps }) => {
	const clip: Clip = { name: motion.clip, channels: [], samplers: [] };
	const input = add(
		Float32Array.from(poses, (_, i) => i / fps),
		"SCALAR",
		false,
		true,
	);
	function track(
		node: number,
		path: "rotation" | "weights" | "scale",
		data: number[],
		times?: Float32Array,
	) {
		const output = add(
			new Float32Array(data),
			path === "rotation" ? "VEC4" : path === "scale" ? "VEC3" : "SCALAR",
		);
		const sampler =
			clip.samplers.push({
				input: times ? add(times, "SCALAR", false, true) : input,
				output,
				interpolation: "LINEAR",
			}) - 1;
		clip.channels.push({ sampler, target: { node, path } });
	}
	for (const bone of [chest, neck, head])
		track(
			bone,
			"rotation",
			poses.flatMap((p) => rotation(p, bone)),
		);
	track(
		chest,
		"scale",
		poses.flatMap((p) => {
			const breath = p.ParamBreath ?? 0;
			return [1 + 0.004 * breath, 1 + 0.006 * breath, 1 + 0.012 * breath];
		}),
	);
	arms.animate(poses, fps, motion.key, track);
	for (const { node, keys, offset } of faces) {
		const samples: number[] = [];
		for (const pose of poses) {
			for (let i = 0; i < offset; i++) samples.push(0);
			for (const k of keys) {
				const t = MathUtils.clamp(
					MathUtils.inverseLerp(...k.range, pose[k.id] ?? k.rest),
					0,
					1,
				);
				const w = Math.round(MathUtils.lerp(...k.weights, t) * 4096) / 4096;
				samples.push(Math.max(w, 0));
				if (bipolar(k)) samples.push(Math.max(-w, 0));
			}
		}
		track(node, "weights", samples);
	}
	return clip;
});
doc.animations = [...animations, base];
const mapping = {
	version: 1,
	focus: [0.003, 0.26, 0.005],
	follow: "Thorax_JNT",
	...(packed.fullBody ? { portraitHeight: 0.297 } : {}),
	expressionNodes: faces.map((f) => f.node),
	motions: cues.map((c) => c.motion),
	inputs: [...controls.values()],
};
doc.extras = { ...doc.extras, formaControls: mapping };
const bytes = build();
await mkdir(dest, { recursive: true });
const name = packed.portraitFit
	? "Midnight-r28-Full"
	: packed.joinedHands
		? "Midnight-r20-Full"
		: packed.fitted
			? "Midnight-r12-Full"
			: packed.fullBody
				? "Midnight-r9-Full"
				: "Midnight-r8-Expressions";
await writeFile(join(dest, `${name}.glb`), bytes);
await writeFile(
	join(dest, `${name}.controls.json`),
	JSON.stringify({ ...mapping, sha256: sha256(bytes) }, null, 2),
);
console.log(
	name,
	sha256(bytes),
	bytes.length,
	animations.length,
	"motions",
	controls.size,
	"controls",
	faces.length,
	"meshes",
);
