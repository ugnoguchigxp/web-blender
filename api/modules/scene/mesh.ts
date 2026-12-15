import { Matrix4, Quaternion, Vector3 } from "three";
import type { Vec } from "../../../shared/schemas/scene";
import { StudioError } from "./document";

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
	scene: number;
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
	bufferViews: {
		buffer: number;
		byteOffset?: number;
		byteLength: number;
		byteStride?: number;
	}[];
};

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

// Sculta's scene GLB uses embedded buffers and Y-up metres.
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
	const binaryStart = jsonEnd + 8;
	const data = new DataView(
		bytes.buffer,
		bytes.byteOffset + binaryStart,
		view.getUint32(jsonEnd, true),
	);

	function accessor(index: number) {
		const access = model.accessors[index];
		const buffer = access && model.bufferViews[access.bufferView];
		if (!access || !buffer || buffer.buffer !== 0) throw invalid();
		const offset = (buffer.byteOffset ?? 0) + (access.byteOffset ?? 0);
		return { access, buffer, offset };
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
				const { access, buffer, offset } = accessor(index);
				if (
					access.type !== "VEC3" ||
					access.componentType !== 5126 ||
					access.count < 1
				)
					throw invalid();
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
									? data.getUint32(start, true)
									: size === 2
										? data.getUint16(start, true)
										: data.getUint8(start);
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
					const { access, buffer, offset } = accessor(index);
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
							buffer.byteLength - (access.byteOffset ?? 0),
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
	for (const root of model.scenes[model.scene]?.nodes ?? [])
		visit(root, new Matrix4());
	return result;
}
