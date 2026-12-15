import { gunzipSync } from "fflate";
import { ZSTDDecoder } from "three/addons/libs/zstddec.module.js";
import type { packExample } from "../../../examples/animation/prepare";
import { fingerprint } from "./controls";

// Examples baked before the hand rig used gzip and have no codec field.
type Packed = ReturnType<typeof packExample>;
export type Example = Omit<Packed, "compression"> & {
	compression?: Packed["compression"];
};
async function expand(example: Example) {
	const bytes = Uint8Array.from(atob(example.data), (c) => c.charCodeAt(0));
	if (!example.compression) return gunzipSync(bytes);
	const decoder = new ZSTDDecoder();
	await decoder.init();
	return decoder.decode(bytes);
}

// Interleave the new data with identical buffer views of the saved GLB.
// Check the result before passing it to the regular GLB loader.
export async function unpackExample(base: ArrayBuffer, example: Example) {
	const data = await expand(example);
	const out = new Uint8Array(example.size);
	let pos = 0,
		read = 0;
	for (const [from, offset, length] of example.copies) {
		out.set(data.subarray(read, read + offset - pos), pos);
		read += offset - pos;
		out.set(new Uint8Array(base, from, length), offset);
		pos = offset + length;
	}
	out.set(data.subarray(read), pos);
	if ((await fingerprint(out.buffer)) !== example.sha256)
		throw Error("アニメーション用のデータと保存版が一致しません。");
	return out.buffer;
}
