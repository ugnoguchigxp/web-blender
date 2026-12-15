import { LoadingManager } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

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
	return loader.parseAsync(bytes, "");
}
