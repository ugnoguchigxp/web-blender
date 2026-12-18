import { Matrix4, Quaternion, Vector3 } from "three";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import type { Vec } from "../../../shared/schemas/scene";
import { StudioError } from "./document";

await MeshoptDecoder.ready;

export type PartMesh = {
	position: Vec;
	bottomCenter: Vec;
	layout: string;
	vertices: Float64Array[];
	material: string;
};

type Glb = {
	nodes: {
		name?: string;
		mesh?: number;
		children?: number[];
		matrix?: number[];
		translation?: Vec;
		rotation?: [number, number, number, number];
		scale?: Vec;
	}[];
	scene?: number;
	extensionsRequired?: string[];
	scenes: { nodes: number[] }[];
	meshes: {
		primitives: {
			attributes: Record<string, number>;
			indices?: number;
			material?: number;
			mode?: number;
		}[];
	}[];
	materials?: unknown[];
	accessors: {
		bufferView: number;
		byteOffset?: number;
		componentType: number;
		count: number;
		type: string;
	}[];
	bufferViews: BufferView[];
};

type BufferView = {
	buffer: number;
	byteOffset?: number;
	byteLength: number;
	byteStride?: number;
	extensions?: Partial<
		Record<"EXT_meshopt_compression" | "KHR_meshopt_compression", Compression>
	>;
};
type Compression = {
	buffer: number;
	byteOffset?: number;
	byteLength: number;
	byteStride: number;
	count: number;
	mode: string;
	filter?: string;
};

// These extensions can be measured from the base mesh without rendering.
const measurableExtensions = new Set([
	"EXT_meshopt_compression",
	"KHR_meshopt_compression",
	"KHR_mesh_quantization",
	"EXT_materials_bump",
	"EXT_texture_webp",
	"EXT_texture_avif",
	"KHR_texture_transform",
	"KHR_lights_punctual",
	"KHR_materials_unlit",
	"KHR_materials_anisotropy",
	"KHR_materials_clearcoat",
	"KHR_materials_dispersion",
	"KHR_materials_emissive_strength",
	"KHR_materials_ior",
	"KHR_materials_iridescence",
	"KHR_materials_sheen",
	"KHR_materials_specular",
	"KHR_materials_transmission",
	"KHR_materials_volume",
]);

const invalid = () => new StudioError("部品のメッシュを照合できません");
const units = (n: number) => Math.round(n * 100_000) / 100_000;
const vertexToleranceMm = 0.00001;

export function sameShape(before: PartMesh, after: PartMesh) {
	if (
		before.layout !== after.layout ||
		before.vertices.length !== after.vertices.length
	)
		return false;
	return before.vertices.every((points, i) => {
		const other = after.vertices[i];
		return (
			!!other &&
			points.length === other.length &&
			points.every(
				(value, j) =>
					Math.abs(value - (other[j] ?? Infinity)) <= vertexToleranceMm,
			)
		);
	});
}

// Sculta exports and animated snapshots use embedded buffers and Y-up metres.
export function meshes(
	bytes: Uint8Array,
	triangles?: (
		name: string,
		positions: Float64Array,
		indices: Uint32Array,
	) => void,
): Map<string, PartMesh> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.byteLength < 28 || view.getUint32(0, true) !== 0x46546c67)
		throw invalid();
	const jsonEnd = 20 + view.getUint32(12, true);
	if (
		jsonEnd + 8 > view.byteLength ||
		view.getUint32(jsonEnd + 4, true) !== 0x004e4942
	)
		throw invalid();
	const model: Glb = JSON.parse(
		new TextDecoder().decode(bytes.subarray(20, jsonEnd)),
	);
	const unsupported = model.extensionsRequired?.filter(
		(name) => !measurableExtensions.has(name),
	);
	if (unsupported?.length)
		throw new StudioError(
			`形状計測に未対応の GLB 必須拡張です（${unsupported.join("、")}）。`,
		);
	const binaryStart = jsonEnd + 8;
	const binaryEnd = binaryStart + view.getUint32(jsonEnd, true);
	if (binaryEnd > bytes.byteLength) throw invalid();
	const binary = bytes.subarray(binaryStart, binaryEnd);
	const views = new Map<number, DataView>();

	function embedded(buffer: number, start: number, length: number) {
		if (
			buffer !== 0 ||
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(length) ||
			start < 0 ||
			length < 0 ||
			start + length > binary.byteLength
		)
			throw invalid();
		return binary.subarray(start, start + length);
	}

	function bufferView(index: number, buffer: BufferView) {
		const cached = views.get(index);
		if (cached) return cached;
		const compression =
			buffer.extensions?.KHR_meshopt_compression ??
			buffer.extensions?.EXT_meshopt_compression;
		let raw: Uint8Array;
		if (compression) {
			const { count, byteStride, mode, filter } = compression;
			const source = embedded(
				compression.buffer,
				compression.byteOffset ?? 0,
				compression.byteLength,
			);
			try {
				if (
					!Number.isSafeInteger(count) ||
					!Number.isSafeInteger(byteStride) ||
					count < 1 ||
					byteStride < 1 ||
					count * byteStride !== buffer.byteLength ||
					!MeshoptDecoder.supported
				)
					throw Error();
				raw = new Uint8Array(buffer.byteLength);
				MeshoptDecoder.decodeGltfBuffer(
					raw,
					count,
					byteStride,
					source,
					mode,
					filter,
				);
			} catch {
				throw new StudioError("GLB の meshopt 圧縮データを展開できません。");
			}
		} else {
			raw = embedded(buffer.buffer, buffer.byteOffset ?? 0, buffer.byteLength);
		}
		const data = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
		views.set(index, data);
		return data;
	}

	function accessor(index: number) {
		const access = model.accessors[index];
		const buffer = access && model.bufferViews[access.bufferView];
		if (!access || !buffer) throw invalid();
		return {
			access,
			buffer,
			offset: access.byteOffset ?? 0,
			data: bufferView(access.bufferView, buffer),
		};
	}

	const result = new Map<string, PartMesh>();
	function visit(index: number, parent: Matrix4) {
		const node = model.nodes[index];
		if (!node) throw invalid();
		const matrix = node.matrix
			? new Matrix4().fromArray(node.matrix)
			: new Matrix4().compose(
					new Vector3(...(node.translation ?? [0, 0, 0])),
					new Quaternion(...(node.rotation ?? [0, 0, 0, 1])),
					new Vector3(...(node.scale ?? [1, 1, 1])),
				);
		matrix.premultiply(parent);
		if (node.mesh !== undefined) {
			const name = node.name;
			const mesh = model.meshes[node.mesh];
			if (!name || !mesh || result.has(name)) throw invalid();
			const min = new Vector3(Infinity, Infinity, Infinity);
			const max = new Vector3(-Infinity, -Infinity, -Infinity);
			const v = new Vector3();
			const vertices: Float64Array[] = [];
			for (const primitive of mesh.primitives) {
				const index = primitive.attributes.POSITION;
				if (index === undefined) throw invalid();
				const { access, buffer, offset, data } = accessor(index);
				if (access.componentType !== 5126)
					throw new StudioError(
						"形状計測には32ビット浮動小数点の POSITION が必要です。",
					);
				if (access.type !== "VEC3" || access.count < 1) throw invalid();
				const positions = new Float64Array(access.count * 3);
				for (let i = 0; i < access.count; i++) {
					const start = offset + i * (buffer.byteStride ?? 12);
					v.set(
						data.getFloat32(start, true),
						data.getFloat32(start + 4, true),
						data.getFloat32(start + 8, true),
					).applyMatrix4(matrix);
					v.set(v.x * 1000, -v.z * 1000, v.y * 1000);
					min.min(v);
					max.max(v);
					v.toArray(positions, i * 3);
				}
				if (triangles) {
					if ((primitive.mode ?? 4) !== 4) throw invalid();
					const source =
						primitive.indices === undefined
							? null
							: accessor(primitive.indices);
					const count = source?.access.count ?? access.count;
					if (count % 3 !== 0 || count > 4_000_000) throw invalid();
					const indices = new Uint32Array(count);
					for (let j = 0; j < count; j++) {
						let value = j;
						if (source) {
							const type = source.access.componentType;
							const size =
								type === 5125 ? 4 : type === 5123 ? 2 : type === 5121 ? 1 : 0;
							if (!size || source.access.type !== "SCALAR") throw invalid();
							const start =
								source.offset + j * (source.buffer.byteStride ?? size);
							value =
								size === 4
									? source.data.getUint32(start, true)
									: size === 2
										? source.data.getUint16(start, true)
										: source.data.getUint8(start);
						}
						if (value >= access.count) throw invalid();
						indices[j] = value;
					}
					if (matrix.determinant() < 0)
						for (let j = 0; j < count; j += 3) {
							const first = indices[j] ?? 0;
							indices[j] = indices[j + 1] ?? 0;
							indices[j + 1] = first;
						}
					triangles(name, positions, indices);
				}
				vertices.push(positions);
			}
			const center = min.clone().add(max).multiplyScalar(0.5);
			const low = new Vector3(Infinity, Infinity, min.z);
			const high = new Vector3(-Infinity, -Infinity, min.z);
			const hash = new Bun.CryptoHasher("sha256");
			const material = new Bun.CryptoHasher("sha256");
			vertices.forEach((positions, idx) => {
				const primitive = mesh.primitives[idx];
				if (!primitive) throw invalid();
				const surface = model.materials?.[primitive.material ?? -1] as
					| { extras?: { formaSurface?: unknown } }
					| undefined;
				const texture = surface?.extras?.formaSurface;
				for (let i = 0; i < positions.length; i += 3) {
					v.fromArray(positions, i);
					if (v.z - min.z <= 0.00001) {
						low.min(v);
						high.max(v);
					}
					v.sub(center);
					v.toArray(positions, i);
				}
				for (const [semantic, index] of Object.entries({
					...primitive.attributes,
					INDICES: primitive.indices,
				}).sort(([a], [b]) => a.localeCompare(b))) {
					if (semantic === "POSITION" || index === undefined) continue;
					// UVs and tangents added during texturing describe the material.
					if (texture && /^(TANGENT|TEXCOORD_[01])$/.test(semantic)) continue;
					const { access, data, offset } = accessor(index);
					hash.update(
						JSON.stringify([
							semantic,
							access.count,
							access.componentType,
							access.type,
						]),
					);
					hash.update(
						new Uint8Array(
							data.buffer,
							data.byteOffset + offset,
							data.byteLength - offset,
						),
					);
				}
				hash.update(String(primitive.mode ?? 4));
				material.update(JSON.stringify(texture ?? surface ?? null));
			});
			if (
				!Number.isFinite(center.lengthSq()) ||
				!Number.isFinite(low.lengthSq())
			)
				throw invalid();
			result.set(name, {
				position: center.toArray().map(units) as Vec,
				bottomCenter: low
					.add(high)
					.multiplyScalar(0.5)
					.toArray()
					.map(units) as Vec,
				layout: hash.digest("hex"),
				vertices,
				material: material.digest("hex"),
			});
		}
		for (const child of node.children ?? []) visit(child, matrix);
	}
	for (const root of model.scenes[model.scene ?? 0]?.nodes ?? [])
		visit(root, new Matrix4());
	return result;
}
