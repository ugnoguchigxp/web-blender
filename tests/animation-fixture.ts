import { createHash } from "node:crypto";

// A parent and a triangle with one shape key. The parent turns by 30° in a
// second while the triangle changes shape. The second clip has no rotation.
export function animationFixture({
	animate = true,
	color = false,
	morph = true,
	external = false,
	controls,
	extension,
}: {
	animate?: boolean;
	color?: boolean;
	morph?: boolean;
	external?: boolean;
	controls?: unknown;
	extension?: { name: string; required: boolean };
} = {}) {
	const arrays = [
		[-1, -1, 0, 1, -1, 0, 0, 1, 0],
		[0, 0, 0, 0, 0, 0, 0, -1, 0],
		[0, 1],
		[0, 0, 0, 1, 0, Math.sin(Math.PI / 12), 0, Math.cos(Math.PI / 12)],
		[0, 1],
	];
	if (color) arrays.push(Array(9).fill(1), Array(9).fill(-0.15));
	const bin = Buffer.from(new Float32Array(arrays.flat()).buffer);
	let offset = 0;
	const bufferViews = arrays.map((a) => {
		const view = { buffer: 0, byteOffset: offset, byteLength: a.length * 4 };
		offset += view.byteLength;
		return view;
	});
	const turn = { sampler: 0, target: { node: 0, path: "rotation" } };
	const lower = { sampler: 1, target: { node: 1, path: "weights" } };
	const samplers = [
		{ input: 2, output: 3 },
		{ input: 2, output: 4 },
	];
	const json = JSON.stringify({
		asset: { version: "2.0" },
		extensionsUsed: extension ? [extension.name] : undefined,
		extensionsRequired: extension?.required ? [extension.name] : undefined,
		extras: controls ? { formaControls: controls } : undefined,
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [
			{ name: "Pivot", children: [1] },
			{ name: "Lid", mesh: 0 },
		],
		meshes: [
			{
				primitives: [
					{
						attributes: { POSITION: 0, COLOR_0: color ? 5 : undefined },
						targets: morph
							? [{ POSITION: 1, COLOR_0: color ? 6 : undefined }]
							: undefined,
					},
				],
				extras: morph ? { targetNames: ["Close"] } : undefined,
			},
		],
		accessors: [
			{ type: "VEC3", count: 3, min: [-1, -1, 0], max: [1, 1, 0] },
			{ type: "VEC3", count: 3, min: [0, -1, 0], max: [0, 0, 0] },
			{ type: "SCALAR", count: 2, min: [0], max: [1] },
			{ type: "VEC4", count: 2 },
			{ type: "SCALAR", count: 2 },
			...(color ? [5, 6].map(() => ({ type: "VEC3", count: 3 })) : []),
		].map((def, i) => ({ ...def, componentType: 5126, bufferView: i })),
		buffers: [{ byteLength: bin.length }],
		bufferViews,
		images: external
			? [{ uri: "https://example.invalid/texture.png" }]
			: undefined,
		animations: animate
			? [
					{ name: "Turn", samplers, channels: morph ? [turn, lower] : [turn] },
					...(morph ? [{ name: "Blink", samplers, channels: [lower] }] : []),
				]
			: undefined,
	});
	const chunk = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
	const length = 28 + chunk.length + bin.length;
	const ints = (...n: number[]) => Buffer.from(new Uint32Array(n).buffer);
	const bytes = Buffer.concat([
		ints(0x46546c67, 2, length, chunk.length, 0x4e4f534a),
		chunk,
		ints(bin.length, 0x004e4942),
		bin,
	]);
	const profile = {
		version: 1,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		focus: [0, 0, 0],
		inputs: [
			{
				id: "ParamAngleX",
				label: "左右",
				range: [-30, 30],
				default: 0,
				targets: [{ node: 0, name: "Pivot", axis: "Y", degrees: [-30, 30] }],
			},
			{
				id: "ParamEyeLOpen",
				label: "開き",
				range: [0, 1],
				default: 1,
				targets: [
					{
						node: 1,
						name: "Lid",
						morph: 0,
						targetName: "Close",
						weights: [1, 0],
					},
				],
			},
		],
	};
	return { bytes, profile };
}

export const cues = [
	{ group: "motion", key: "neutral", label: "待機", clip: "Turn" },
	{ group: "emotion", key: "joy", label: "喜び", clip: "Blink" },
];
