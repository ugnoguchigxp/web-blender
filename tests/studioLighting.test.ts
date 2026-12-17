import { expect, test } from "bun:test";
import * as T from "three";
import { createStudioLighting, hasColorMap } from "../web/src/studioLighting";

function fixture(up: "y" | "z" = "y") {
	const scene = new T.Scene();
	const fill = new T.AmbientLight();
	scene.add(fill);
	const environment = new T.Texture();
	scene.environment = environment;
	const renderer = {
		toneMapping: T.NoToneMapping,
		toneMappingExposure: 1,
		shadowMap: { type: T.PCFShadowMap, enabled: false, autoUpdate: true },
		capabilities: { maxTextureSize: 1024, getMaxAnisotropy: () => 4 },
	} as unknown as T.WebGLRenderer;
	const studio = createStudioLighting(renderer, scene, up);
	return { scene, renderer, studio, fill, environment };
}

test("studio preserves map identity and restores editor lights and shadow settings", () => {
	const { scene, renderer, studio, fill, environment } = fixture();
	const material = new T.MeshStandardMaterial();
	const mesh = new T.Mesh(new T.BoxGeometry(), material);
	expect(hasColorMap(mesh)).toBe(false);
	const image = new T.Texture();
	material.map = image;
	expect(hasColorMap(mesh)).toBe(true);
	studio.prepare(mesh);
	studio.enable(true);
	studio.fit(new T.Box3().setFromObject(mesh));
	expect(material.map).toBe(image);
	expect(image.anisotropy).toBe(4);
	expect(mesh.castShadow && mesh.receiveShadow).toBe(true);
	expect(fill.visible).toBe(false);
	expect(scene.environment).toBeNull();
	expect(renderer.toneMapping).toBe(T.AgXToneMapping);
	expect(renderer.shadowMap.type).toBe(T.VSMShadowMap);
	expect(renderer.shadowMap.needsUpdate).toBe(true);
	studio.enable(false);
	expect(fill.visible).toBe(true);
	expect(scene.environment).toBe(environment);
	expect(renderer.toneMapping).toBe(T.NoToneMapping);
	expect(renderer.shadowMap).toMatchObject({
		enabled: false,
		autoUpdate: true,
		type: T.PCFShadowMap,
	});
	studio.dispose();
	expect(scene.children).toEqual([fill]);
});

test("identical studio in Y-up metres and Z-up millimetres, including off-centre bounds", () => {
	const rotation = new T.Matrix4()
		.makeRotationX(Math.PI / 2)
		.scale(new T.Vector3(1000, 1000, 1000));
	const box = new T.Box3(
		new T.Vector3(-0.3, 0, -0.1),
		new T.Vector3(0.5, 1.6, 0.45),
	);
	function lights(up: "y" | "z", bounds: T.Box3) {
		const f = fixture(up);
		f.studio.fit(bounds);
		f.scene.updateMatrixWorld(true);
		const points: T.Vector3[] = [];
		f.scene.traverse((o) => {
			if (o instanceof T.RectAreaLight || o instanceof T.DirectionalLight) {
				points.push(o.getWorldPosition(new T.Vector3()));
				if (o instanceof T.DirectionalLight) {
					points.push(o.target.getWorldPosition(new T.Vector3()));
					expect(o.shadow.mapSize.width).toBe(1024);
					expect(
						o.shadow.normalBias /
							(o.shadow.camera.right - o.shadow.camera.left),
					).toBeCloseTo(3.4 / (2.24 * 1024), 8);
				}
			}
		});
		f.studio.dispose();
		return points;
	}
	const y = lights("y", box);
	const z = lights("z", box.clone().applyMatrix4(rotation));
	expect(z.length).toBe(7);
	expect(y.length).toBe(z.length);
	for (const [i, p] of y.entries()) {
		const offset = z[i];
		if (!offset) throw new Error("Missing light");
		expect(p.applyMatrix4(rotation).distanceTo(offset)).toBeLessThan(1e-8);
	}
});
