import { expect, test } from "bun:test";
import { Mesh } from "three";
import { parseGlb } from "../web/src/glb";
import { animationFixture } from "./animation-fixture";

test("RGB morph targets tint a mesh without affecting the base alpha", async () => {
	const { bytes } = animationFixture({ color: true });
	const model = await parseGlb(Uint8Array.from(bytes).buffer);
	const node = model.scene.getObjectByName("Lid");
	if (!(node instanceof Mesh)) throw Error("Expected the animated mesh");
	const base = node.geometry.attributes.color,
		delta = node.geometry.morphAttributes.color[0];
	expect(base.itemSize).toBe(4);
	expect(delta.itemSize).toBe(4);
	expect(base.getW(0)).toBe(1);
	expect(delta.getW(0)).toBe(0);
	expect(delta.getY(1)).toBeCloseTo(-0.15);
});
