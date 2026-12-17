// Optional local example for a saved GLB. Keep geometry and textures in the
// revision and package only the changes needed to reproduce the animated GLB.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

function views(bytes: Buffer) {
	const end = 20 + bytes.readUInt32LE(12);
	const doc = JSON.parse(bytes.toString("utf8", 20, end));
	const spans: { offset: number; length: number; hash: string }[] = [];
	for (const view of doc.bufferViews) {
		const offset = end + 8 + (view.byteOffset ?? 0);
		const length = view.byteLength;
		if (view.buffer !== 0 || offset + length > bytes.length)
			throw Error("埋め込み形式の GLB が必要です。");
		spans.push({
			offset,
			length,
			hash: sha(bytes.subarray(offset, offset + length)),
		});
	}
	return spans.sort((a, b) => a.offset - b.offset);
}

export function packExample(
	base: Buffer,
	animated: Buffer,
	name: string,
	label: string,
	largePreview = false,
) {
	const original = new Map(views(base).map((v) => [v.hash, v.offset]));
	const copies: [number, number, number][] = [];
	const literals: Buffer[] = [];
	let pos = 0;
	for (const { hash, offset, length } of views(animated)) {
		const from = original.get(hash);
		if (from === undefined || offset < pos) continue;
		if (pos < offset) literals.push(animated.subarray(pos, offset));
		const last = copies.at(-1);
		if (last && pos === offset && last[0] + last[2] === from) last[2] += length;
		else copies.push([from, offset, length]);
		pos = offset + length;
	}
	literals.push(animated.subarray(pos));
	const data = Bun.zstdCompressSync(Buffer.concat(literals), { level: 19 });
	// The normal bundle budget remains 512 KiB. Larger rigs can opt into
	// one MiB locally only when the saved model supplies most of the GLB.
	const shared = copies.reduce((n, [, , length]) => n + length, 0);
	const budget = largePreview && shared >= animated.length / 2 ? 1024 : 512;
	if (!copies.length || data.length > budget * 1024)
		throw Error(
			"共通データが不足しています。手元の GLB として開いてください。",
		);
	return {
		name,
		label,
		base: sha(base),
		sha256: sha(animated),
		size: animated.length,
		copies,
		compression: "zstd" as const,
		data: data.toString("base64"),
	};
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const large = args.at(-1) === "--large-preview";
	if (large) args.pop();
	const [base, animated, label] = args;
	if (!base || !animated)
		throw Error(
			"bun examples/animation/prepare.ts 保存版.glb アニメーション付き.glb [表示名] [--large-preview]",
		);
	const pack = packExample(
		await readFile(base),
		await readFile(animated),
		basename(animated),
		label || "動きの見本",
		large,
	);
	await mkdir("out", { recursive: true });
	await writeFile("out/animation-preview.json", JSON.stringify(pack));
}
