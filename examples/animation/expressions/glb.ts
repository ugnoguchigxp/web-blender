import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const sha256 = (bytes: Buffer) =>
	createHash("sha256").update(bytes).digest("hex");
type Path = "weights" | "rotation" | "scale";
export type Primitive = {
	indices: number;
	attributes: Record<string, number>;
	targets?: { POSITION: number; COLOR_0?: number }[];
};
type Mesh = {
	primitives: Primitive[];
	extras?: { targetNames: string[] };
	weights?: number[];
};
export type Clip = {
	name: string;
	samplers: { input: number; output: number; interpolation: "LINEAR" }[];
	channels: { sampler: number; target: { node: number; path: Path } }[];
};
type Document = {
	asset: { generator: string };
	scene: number;
	scenes: { nodes: number[] }[];
	nodes: {
		mesh?: number;
		translation?: number[];
		rotation?: number[];
		name: string;
		children?: number[];
	}[];
	meshes: Mesh[];
	skins: { joints: number[]; skeleton: number; inverseBindMatrices: number }[];
	animations: Clip[];
	buffers: { byteLength: number }[];
	bufferViews: {
		buffer: number;
		byteLength: number;
		byteOffset: number;
		target?: number;
	}[];
	accessors: {
		bufferView: number;
		byteOffset?: number;
		componentType: number;
		count: number;
		type: keyof typeof width;
		min?: number[];
		max?: number[];
	}[];
	extras?: Record<string, unknown>;
};
const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export function required<T>(item: T | undefined): T {
	if (item === undefined) throw Error("GLB のデータに必要な要素がありません。");
	return item;
}

// Append to the packed, validated source. All existing buffers, UVs, indices
// and material images retain their original bytes and accessor indices.
export function editRig(source: string) {
	const bytes = readFileSync(source);
	const digest = sha256(bytes);
	const portraitFit =
		digest ===
		"21d8be8b53b6ffd103f816b1edf3e12421062f985c115528157352f159477628";
	const joinedHands =
		portraitFit ||
		digest ===
			"5000b2a0f214be85b7d9fe8528ae7d6d12e34dd4619b777bf453e296c859311e";
	const fitted =
		joinedHands ||
		digest ===
			"30df085c9b20ea6da08e9ea237fe8fa0a3b962de3dae4c35a62935c13bebac5a";
	const fullBody =
		fitted ||
		digest ===
			"9bdc0eb76d8c7a1560e1ba6b39245cdc03f1a28aba85ff42f1341fa0ccd5ca77";
	if (
		!fullBody &&
		digest !==
			"7e281bd255993297518a0e0319c4b37cc21e160804be2d957963a430a31eda3b"
	)
		throw Error("対応する Midnight の基本リグが必要です。");
	const end = 20 + bytes.readUInt32LE(12);
	const doc: Document = JSON.parse(bytes.toString("utf8", 20, end));
	const data = bytes.subarray(end + 8);
	const buffers: Buffer[] = [data];
	const cache = new Map<string, number>();
	const storage = required(doc.buffers[0]);
	const floats = (id: number) => {
		const acc = required(doc.accessors[id]);
		if (acc.componentType !== 5126) throw Error("Expected float accessor");
		return new Float32Array(
			data.buffer,
			data.byteOffset +
				required(doc.bufferViews[acc.bufferView]).byteOffset +
				(acc.byteOffset ?? 0),
			acc.count * width[acc.type],
		);
	};
	function add(
		values: Float32Array | Uint8Array | Uint16Array,
		type: keyof typeof width,
		vertex = false,
		bounds = false,
	) {
		const payload = Buffer.from(
			values.buffer,
			values.byteOffset,
			values.byteLength,
		);
		const key = [
			values.constructor.name,
			type,
			vertex,
			bounds,
			sha256(payload),
		].join("/");
		const cached = cache.get(key);
		if (cached !== undefined) return cached;

		const view =
			doc.bufferViews.push({
				buffer: 0,
				byteOffset: storage.byteLength,
				byteLength: values.byteLength,
				...(values instanceof Uint16Array
					? { target: 34963 }
					: vertex
						? { target: 34962 }
						: {}),
			}) - 1;
		const pad = -payload.length & 3;
		buffers.push(payload, Buffer.alloc(pad));
		storage.byteLength += payload.length + pad;
		const n = width[type];
		const min = Array<number>(n).fill(Infinity),
			max = Array<number>(n).fill(-Infinity);
		if (bounds)
			values.forEach((v, i) => {
				const a = i % n;
				min[a] = Math.min(min[a] ?? Infinity, v);
				max[a] = Math.max(max[a] ?? -Infinity, v);
			});
		const index =
			doc.accessors.push({
				bufferView: view,
				componentType:
					values instanceof Uint16Array
						? 5123
						: values instanceof Uint8Array
							? 5121
							: 5126,
				count: values.length / n,
				type,
				...(bounds ? { min, max } : {}),
			}) - 1;
		cache.set(key, index);
		return index;
	}
	function build() {
		doc.asset.generator += " + facial animation";
		const json = Buffer.from(JSON.stringify(doc));
		const padded = Buffer.concat([json, Buffer.alloc(-json.length & 3, 32)]);
		const size = storage.byteLength;
		const words = (...numbers: number[]) =>
			Buffer.from(new Uint32Array(numbers).buffer);
		return Buffer.concat([
			words(
				0x46546c67,
				2,
				28 + padded.length + size,
				padded.length,
				0x4e4f534a,
			),
			padded,
			words(size, 0x004e4942),
			...buffers,
		]);
	}
	return {
		doc,
		floats,
		add,
		build,
		fullBody,
		fitted,
		joinedHands,
		portraitFit,
	};
}
