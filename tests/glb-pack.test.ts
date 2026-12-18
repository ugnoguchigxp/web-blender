import { expect, test } from "bun:test";
import { NodeIO } from "@gltf-transform/core";
import sharp from "sharp";
import { readJson, replaceJson } from "../cli/glb/json";
import { packGlb } from "../cli/glb/pack";
import { animationFixture } from "./animation-fixture";

test("packing keeps animation, node placement, texture data and the named controls", async () => {
	const io = new NodeIO();
	const fixture = animationFixture();
	const document = await io.readBinary(fixture.bytes);
	const pixels = Buffer.from([
		48, 34, 28, 0, 206, 32, 82, 64, 38, 154, 110, 200, 231, 202, 169, 255,
	]);
	const png = await sharp(pixels, {
		raw: { width: 2, height: 2, channels: 4 },
	})
		.png()
		.toBuffer();
	const color = document
		.createTexture("Tint")
		.setImage(png)
		.setMimeType("image/png");
	const normal = document
		.createTexture("Detail")
		.setImage(png)
		.setMimeType("image/png");
	const root = document.getRoot();
	const primitive = root.listMeshes()[0]?.listPrimitives()[0];
	if (!primitive) throw Error("The fixture needs a primitive");
	const buffer = root.listBuffers()[0];
	if (!buffer) throw Error("The fixture needs a buffer");
	const material = document
		.createMaterial()
		.setBaseColorTexture(color)
		.setNormalTexture(normal);
	primitive.setMaterial(material);
	primitive.setAttribute(
		"NORMAL",
		document
			.createAccessor()
			.setBuffer(buffer)
			.setType("VEC3")
			.setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])),
	);
	const morph = primitive.listTargets()[0]?.getAttribute("POSITION");
	if (!morph) throw Error("The fixture needs a morph target");
	// Rounding the first component produces a signed zero that sparse storage omits.
	morph
		.setArray(new Float32Array([-1e-8, 0, 0, 0, 0, 0, 0, -1, 0]))
		.setSparse(true);
	const original = Buffer.from(await io.writeBinary(document));
	const json = readJson(original);
	const pivot = json.nodes?.[0];
	if (!pivot) throw Error("The fixture needs the animated parent");
	pivot.scale = [1.000001, 1, 1];
	json.asset.extras = { avatarAO: "COLOR_0" };
	const { packed } = await packGlb(replaceJson(original, json), {
		...fixture.profile,
		expressionNodes: ["Lid"],
		inputs: fixture.profile.inputs.map((input) => ({
			...input,
			targets: input.targets.map((target) => ({ ...target, node: 99 })),
		})),
	});
	const output = readJson(packed);
	expect(output.asset.extras).toEqual({ avatarAO: "COLOR_0" });
	expect(output.nodes?.[0]?.scale).toEqual([1.000001, 1, 1]);
	expect(output.animations?.map((clip) => clip.name)).toEqual([
		"Turn",
		"Blink",
	]);
	expect(output.extensionsRequired).toEqual(
		expect.arrayContaining([
			"EXT_meshopt_compression",
			"KHR_mesh_quantization",
			"EXT_texture_webp",
		]),
	);
	expect(output.extras?.formaControls).toMatchObject({
		expressionNodes: [1],
		inputs: [
			{ targets: [{ node: 0, name: "Pivot" }] },
			{ targets: [{ node: 1, name: "Lid", morph: 0 }] },
		],
	});
	const colorTexture = output.textures?.find(
		(texture) => texture.extensions?.EXT_texture_webp,
	);
	const imageIndex = (
		colorTexture?.extensions?.EXT_texture_webp as { source: number } | undefined
	)?.source;
	const image =
		imageIndex === undefined ? undefined : output.images?.[imageIndex];
	const end = 20 + packed.readUInt32LE(12);
	const view = output.bufferViews?.[image?.bufferView ?? -1];
	if (!view) throw Error("Expected an embedded WebP");
	const start = end + 8 + (view.byteOffset ?? 0);
	const webp = packed.subarray(start, start + view.byteLength);
	const expected = await sharp(png)
		.webp({ quality: 70, alphaQuality: 100, effort: 6, smartSubsample: true })
		.toBuffer();
	expect(webp.equals(expected)).toBe(true);
	const dataImage = output.images?.find(
		(image) => image.mimeType === "image/png",
	);
	const dataView = output.bufferViews?.[dataImage?.bufferView ?? -1];
	if (!dataView) throw Error("Expected the original normal map");
	const offset = end + 8 + (dataView.byteOffset ?? 0);
	expect(
		packed.subarray(offset, offset + dataView.byteLength).equals(png),
	).toBe(true);
	await expect(packGlb(packed)).rejects.toThrow("圧縮済み");
});
