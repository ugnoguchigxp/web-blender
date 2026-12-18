import { expect, test } from "bun:test";
import { Mesh } from "three";
import { meshes } from "../api/modules/scene/mesh";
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

test("a GLB packed with meshopt opens with the same vertices", async () => {
	// One quad, written with EXT_meshopt_compression as the published samples are.
	const packed = Buffer.from(
		"Z2xURgIAAACoBAAAKAQAAEpTT057ImFzc2V0Ijp7ImdlbmVyYXRvciI6ImdsVEYtVHJhbnNmb3JtIHY0LjUuMSIsInZlcnNpb24iOiIyLjAifSwiYWNjZXNzb3JzIjpbeyJ0eXBlIjoiVkVDMyIsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo0LCJtYXgiOlsxLjUsMi4yNSwwXSwibWluIjpbMCwwLC0zLjEyNV0sIm5vcm1hbGl6ZWQiOmZhbHNlLCJieXRlT2Zmc2V0IjowLCJidWZmZXJWaWV3IjowfSx7InR5cGUiOiJTQ0FMQVIiLCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6Niwibm9ybWFsaXplZCI6ZmFsc2UsImJ5dGVPZmZzZXQiOjAsImJ1ZmZlclZpZXciOjF9XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MSwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6NDgsInRhcmdldCI6MzQ5NjIsImJ5dGVTdHJpZGUiOjEyLCJleHRlbnNpb25zIjp7IkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIjp7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6NzksIm1vZGUiOiJBVFRSSUJVVEVTIiwiYnl0ZVN0cmlkZSI6MTIsImNvdW50Ijo0fX19LHsiYnVmZmVyIjoxLCJieXRlT2Zmc2V0Ijo0OCwiYnl0ZUxlbmd0aCI6MTIsInRhcmdldCI6MzQ5NjMsImV4dGVuc2lvbnMiOnsiRVhUX21lc2hvcHRfY29tcHJlc3Npb24iOnsiYnVmZmVyIjowLCJieXRlT2Zmc2V0Ijo4MCwiYnl0ZUxlbmd0aCI6MTksIm1vZGUiOiJUUklBTkdMRVMiLCJieXRlU3RyaWRlIjoyLCJjb3VudCI6Nn19fV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjEwMH0seyJieXRlTGVuZ3RoIjo2MCwiZXh0ZW5zaW9ucyI6eyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiI6eyJmYWxsYmFjayI6dHJ1ZX19fV0sIm1lc2hlcyI6W3sicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MH0sIm1vZGUiOjQsImluZGljZXMiOjF9XX1dLCJub2RlcyI6W3sibmFtZSI6IlBhY2tlZCIsIm1lc2giOjB9XSwic2NlbmVzIjpbeyJub2RlcyI6WzBdfV0sImV4dGVuc2lvbnNVc2VkIjpbIkVYVF9tZXNob3B0X2NvbXByZXNzaW9uIl0sImV4dGVuc2lvbnNSZXF1aXJlZCI6WyJFWFRfbWVzaG9wdF9jb21wcmVzc2lvbiJdfWQAAABCSU4AoAAAATwAAAB/gAE8AAAAfn0AAAEPAAAAIB8BDwAAAIB/AAABAwAAAJABAwAAAH8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADh8AAAdodWZ3iphmWJaJgBaQAAAA==",
		"base64",
	);
	const model = await parseGlb(Uint8Array.from(packed).buffer);
	const node = model.scene.getObjectByName("Packed");
	if (!(node instanceof Mesh)) throw Error("Expected the packed mesh");
	expect(Array.from(node.geometry.attributes.position.array)).toEqual([
		0, 0, 0, 1.5, 0, 0, 0, 2.25, 0, 0, 0, -3.125,
	]);
	expect(Array.from(node.geometry.index?.array ?? [])).toEqual([
		0, 1, 2, 0, 2, 3,
	]);
	let measured = 0;
	meshes(packed, (name, positions, indices) => {
		measured++;
		expect(name).toBe("Packed");
		expect([...positions]).toEqual([
			0, -0, 0, 1500, -0, 0, 0, -0, 2250, 0, 3125, 0,
		]);
		expect([...indices]).toEqual([0, 1, 2, 0, 2, 3]);
	});
	expect(measured).toBe(1);
});
