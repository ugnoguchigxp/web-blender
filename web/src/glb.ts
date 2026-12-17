import {
	type BufferAttribute,
	Float32BufferAttribute,
	type InterleavedBufferAttribute,
	LoadingManager,
	Mesh,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

// Three r186 accumulates morph colors into a vec4 even with RGB attributes.
// Use its RGBA path. Relative targets must not change the base opacity.
function rgba(
	attribute: BufferAttribute | InterleavedBufferAttribute,
	alpha: number,
) {
	if (attribute.itemSize !== 3) return attribute;
	const color = new Float32BufferAttribute(attribute.count * 4, 4);
	for (let i = 0; i < attribute.count; i++) {
		color.setXYZW(
			i,
			attribute.getX(i),
			attribute.getY(i),
			attribute.getZ(i),
			alpha,
		);
	}
	return color;
}

// Keep the native glTF coordinate system. Only the editor needs mm and Z-up.
export async function parseGlb(bytes: ArrayBuffer) {
	const header = new DataView(bytes);
	if (
		bytes.byteLength < 20 ||
		header.getUint32(0, true) !== 0x46546c67 ||
		header.getUint32(4, true) !== 2 ||
		header.getUint32(8, true) !== bytes.byteLength
	)
		throw Error("GLB 2.0 のファイルを選んでください。");

	const manager = new LoadingManager();
	const external =
		"外部参照があります。画像と形状を埋め込んだ GLB を選んでください。";
	manager.setURLModifier((url) => {
		if (!url.startsWith("blob:") && !url.startsWith("data:"))
			throw Error(external);
		return url;
	});
	// Texture failures can be silently ignored by GLTFLoader. Check the source
	// URIs before the loader creates its own internal blob URLs.
	const loader = new GLTFLoader(manager).register(({ json }) => {
		for (const source of [...(json.buffers ?? []), ...(json.images ?? [])]) {
			if (source.uri !== undefined && !source.uri.startsWith("data:"))
				throw Error(external);
		}
		return { name: "embeddedResources" };
	});
	const gltf = await loader.parseAsync(bytes, "");
	for (const scene of gltf.scenes)
		scene.traverse((object) => {
			if (!(object instanceof Mesh)) return;
			const geometry = object.geometry;
			const colors = geometry.morphAttributes.color;
			const base = geometry.getAttribute("color");
			if (!base || !colors?.length) return;
			geometry.setAttribute("color", rgba(base, 1));
			geometry.morphAttributes.color = colors.map((color: BufferAttribute) =>
				rgba(color, geometry.morphTargetsRelative ? 0 : 1),
			);
		});
	return gltf;
}
