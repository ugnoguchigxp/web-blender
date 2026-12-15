import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import type {
	SurfaceTexture,
	TextureBindings,
} from "../../../shared/schemas/texture";
import { StudioError } from "./document";
import type { textureAssets } from "./texture-assets";

type Primitive = {
	attributes: Record<string, number>;
	indices: number;
	material: number;
};
type Model = {
	nodes: { mesh?: number; name?: string }[];
	meshes: { primitives: Primitive[] }[];
	materials: unknown[];
	buffers: { byteLength: number }[];
	bufferViews: {
		buffer: number;
		byteOffset?: number;
		byteLength: number;
		byteStride?: number;
		target?: number;
	}[];
	accessors: {
		bufferView: number;
		byteOffset?: number;
		componentType: number;
		count: number;
		type: string;
	}[];
	images?: { name: string; bufferView: number; mimeType: string }[];
	textures?: { source: number; sampler?: number }[];
	samplers?: { wrapS: number; wrapT: number }[];
};

function project(pos: Float32Array, mode: SurfaceTexture["projection"]) {
	const low = new Vector3(Infinity, Infinity, Infinity);
	const high = new Vector3(-Infinity, -Infinity, -Infinity);
	const p = new Vector3();
	for (let i = 0; i < pos.length; i += 3) {
		p.fromArray(pos, i);
		low.min(p);
		high.max(p);
	}
	const center = low.clone().lerp(high, 0.5);
	const size = high.clone().sub(low);
	const uv = new Float32Array((pos.length / 3) * 2);
	for (let i = 0, j = 0; i < pos.length; i += 3) {
		p.fromArray(pos, i).sub(center);
		const u =
			mode === "cylinder"
				? Math.atan2(p.x, p.z) / (Math.PI * 2)
				: mode === "side"
					? -p.z / (size.z || 1)
					: p.x / (size.x || 1);
		const v = mode === "top" ? p.z / (size.z || 1) : -p.y / (size.y || 1);
		uv[j++] = u + 0.5;
		uv[j++] = v + 0.5;
	}
	return uv;
}

function tangents(
	pos: Float32Array,
	normals: Float32Array,
	indices: Uint16Array | Uint32Array,
	uv: Float32Array,
) {
	const geo = new BufferGeometry();
	geo.setAttribute("position", new BufferAttribute(pos, 3));
	geo.setAttribute("normal", new BufferAttribute(normals, 3));
	geo.setIndex(new BufferAttribute(indices, 1));
	geo.setAttribute("uv", new BufferAttribute(uv, 2));
	geo.computeTangents();
	const out = geo.getAttribute("tangent");
	const t = new Vector3(),
		n = new Vector3();
	for (let i = 0; i < out.count; i++) {
		n.fromArray(normals, 3 * i);
		t.fromBufferAttribute(out, i);
		if (!(t.lengthSq() > 0.001)) {
			if (Math.abs(n.z) > 0.8) t.set(0, n.z, -n.y);
			else t.set(n.y, -n.x, 0);
			t.normalize();
			out.setXYZW(i, t.x, t.y, t.z, 1);
		}
	}
	return out.array as Float32Array;
}

// Only consume the engine's own indexed, packed GLB. External data contributes
// images and UV coordinates, never node transforms, faces or vertex positions.
export function textureGlb(
	source: Buffer,
	ids: Record<string, string>,
	bindings: TextureBindings,
	assets: ReturnType<typeof textureAssets>,
) {
	const end = 20 + source.readUInt32LE(12);
	const g: Model = JSON.parse(source.toString("utf8", 20, end));
	const original = source.subarray(end + 8);
	const chunks = [original];
	let length = original.length;
	const imageIds = new Map<string, number>(),
		samplers = new Map<string, number>(),
		materials = new Map<string, number>();
	g.images ??= [];
	g.textures ??= [];
	const { images, textures } = g;
	function append(data: Buffer, target?: number) {
		const index =
			g.bufferViews.push({
				buffer: 0,
				byteOffset: length,
				byteLength: data.length,
				target,
			}) - 1;
		const pad = -data.length & 3;
		chunks.push(data, Buffer.alloc(pad));
		length += data.length + pad;
		if (length > 128 * 1024 * 1024)
			throw new StudioError("テクスチャー付き GLB が128 MiBを超えます");
		return index;
	}
	function attrib(data: Float32Array, size: 2 | 4) {
		const bufferView = append(
			Buffer.from(data.buffer, data.byteOffset, data.byteLength),
			34962,
		);
		return (
			g.accessors.push({
				bufferView,
				componentType: 5126,
				count: data.length / size,
				type: size === 2 ? "VEC2" : "VEC4",
			}) - 1
		);
	}
	function data(index: number | undefined, type: string) {
		const a = index === undefined ? undefined : g.accessors[index];
		const v = a && g.bufferViews[a.bufferView];
		if (!v || v.byteStride || a?.type !== type || v.buffer !== 0)
			throw new StudioError("メッシュの属性が不正です");
		const offset = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
		return { a, offset };
	}
	function floats(index: number | undefined) {
		const { a, offset } = data(index, "VEC3");
		if (a.componentType !== 5126) throw new StudioError("頂点形式が不正です");
		return new Float32Array(
			original.buffer,
			original.byteOffset + offset,
			a.count * 3,
		);
	}
	function image(hash: string, clamp = false) {
		const key = hash + (clamp ? "c" : "r");
		const id = samplers.get(key);
		if (id !== undefined) return id;
		let img = imageIds.get(hash);
		if (img === undefined) {
			const bufferView = append(assets.get(hash, "png"));
			img = images.push({ name: hash, bufferView, mimeType: "image/png" }) - 1;
			imageIds.set(hash, img);
		}
		if (clamp) g.samplers ??= [{ wrapS: 33071, wrapT: 33071 }];
		const index =
			textures.push({ source: img, sampler: clamp ? 0 : undefined }) - 1;
		samplers.set(key, index);
		return index;
	}
	function surface(binding: SurfaceTexture, base: number, second: boolean) {
		const signature = JSON.stringify([binding, base, second]);
		const existing = materials.get(signature);
		if (existing !== undefined) return existing;
		const pbr = {
			baseColorFactor: [...(binding.tint ?? [1, 1, 1]), 1],
			baseColorTexture: {
				index: image(binding.baseColor, binding.clamp),
				texCoord: second ? 1 : 0,
			},
			metallicFactor: 0,
			roughnessFactor: binding.roughness,
			metallicRoughnessTexture: binding.roughnessMap
				? { index: image(binding.roughnessMap) }
				: undefined,
		};
		const ix =
			g.materials.push({
				name: binding.name,
				pbrMetallicRoughness: pbr,
				normalTexture: binding.normal
					? { index: image(binding.normal), scale: binding.normalScale }
					: undefined,
				// Stable comparison data, independent of sampler slots or the material order.
				extras: {
					formaSurface: { binding, original: g.materials[base] ?? null },
				},
			}) - 1;
		materials.set(signature, ix);
		return ix;
	}
	const applied = new Set<string>();
	for (const node of g.nodes) {
		const id = node.name && ids[node.name];
		const b = id && bindings[id];
		if (!id || !b || node.mesh === undefined) continue;
		const mesh = g.meshes[node.mesh];
		if (mesh?.primitives.length !== 1)
			throw new StudioError("部品ごとに1つのメッシュが必要です");
		for (const pr of mesh.primitives) {
			const attr = pr.attributes;
			const pos = floats(attr.POSITION);
			const { a, offset } = data(pr.indices, "SCALAR");
			if (a.componentType !== 5123 && a.componentType !== 5125)
				throw new StudioError("頂点番号が不正です");
			const idx =
				a.componentType === 5123
					? new Uint16Array(
							original.buffer,
							original.byteOffset + offset,
							a.count,
						)
					: new Uint32Array(
							original.buffer,
							original.byteOffset + offset,
							a.count,
						);
			let uv: Float32Array, uv1: Float32Array | undefined;
			if (b.uv) {
				const raw = assets.get(b.uv, "uv");
				const bytes = (pos.length / 3) * 8;
				const layout = new Bun.CryptoHasher("sha256").update(idx).digest();
				if (
					!raw.subarray(0, 32).equals(layout) ||
					!(raw.length === 32 + bytes || raw.length === 32 + bytes * 2)
				) {
					throw new StudioError(
						node.name +
							" の頂点構成とUVが一致しません。テクスチャーを外すか貼り方を変更してください",
					);
				}
				const uvSet = (start: number) =>
					new Float32Array(
						raw.buffer.slice(
							raw.byteOffset + start,
							raw.byteOffset + start + bytes,
						),
					);
				uv = uvSet(32);
				if (raw.length > 32 + bytes) uv1 = uvSet(32 + bytes);
			} else uv = project(pos, b.projection);
			if (b.repeat !== 1)
				for (let i = 0; i < uv.length; i++) uv[i] = (uv[i] ?? 0) * b.repeat;
			attr.TEXCOORD_0 = attrib(uv, 2);
			if (uv1) attr.TEXCOORD_1 = attrib(uv1, 2);
			if (b.normal)
				attr.TANGENT = attrib(tangents(pos, floats(attr.NORMAL), idx, uv), 4);
			pr.material = surface(b, pr.material, !!uv1);
		}
		applied.add(id);
	}
	if (applied.size !== Object.keys(bindings).length)
		throw new StudioError("テクスチャーの対象部品が見つかりません");
	const used = new Map<number, number>();
	for (const m of g.meshes)
		for (const p of m.primitives) {
			if (p.material === undefined) continue;
			if (!used.has(p.material)) used.set(p.material, used.size);
			p.material = used.get(p.material) ?? 0;
		}
	g.materials = Array.from(used.keys(), (i) => g.materials[i]);
	g.buffers = [{ byteLength: length }];
	const json = Buffer.from(JSON.stringify(g)),
		pad = -json.length & 3;
	const header = Buffer.from(source.subarray(0, 20));
	header.writeUInt32LE(28 + json.length + pad + length, 8);
	header.writeUInt32LE(json.length + pad, 12);
	const binary = Buffer.alloc(8);
	binary.writeUInt32LE(length, 0);
	binary.writeUInt32LE(0x004e4942, 4);
	return Buffer.concat([
		header,
		json,
		Buffer.alloc(pad, 32),
		binary,
		...chunks,
	]);
}
