import type {
	BufferAttribute,
	InterleavedBufferAttribute,
	Material,
} from "three";

// The bake supplies gray AO on meshes without a tint. Where it multiplied AO
// into an existing RGB tint, the two values cannot be recovered independently.
export function hasVertexOcclusion(
	color: BufferAttribute | InterleavedBufferAttribute,
) {
	let shaded = false;
	for (let i = 0; i < color.count; i++) {
		const r = color.getX(i);
		if (r !== color.getY(i) || r !== color.getZ(i)) return false;
		if (r < 1) shaded = true;
	}
	return shaded;
}

export const shadeVertexOcclusion: Material["onBeforeCompile"] = (shader) => {
	shader.fragmentShader = shader.fragmentShader
		.replace("#include <color_fragment>", "diffuseColor.a *= vColor.a;")
		.replace(
			"#include <aomap_fragment>",
			`#include <aomap_fragment>
float vertexOcclusion = clamp(vColor.r, 0.0, 1.0);
reflectedLight.indirectDiffuse *= vertexOcclusion;
#ifdef USE_CLEARCOAT
	clearcoatSpecularIndirect *= vertexOcclusion;
#endif
#ifdef USE_SHEEN
	sheenSpecularIndirect *= vertexOcclusion;
#endif
#if defined( USE_ENVMAP ) && defined( STANDARD )
	reflectedLight.indirectSpecular *= computeSpecularOcclusion(
		saturate(dot(geometryNormal, geometryViewDir)), vertexOcclusion, material.roughness
	);
#endif`,
		);
};
