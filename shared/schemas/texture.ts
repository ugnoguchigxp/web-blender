import { z } from "zod";

export const textureLimit = 8 * 1024 * 1024;
export const assetId = z.string().regex(/^[0-9a-f]{64}$/);
export const textureProjection = z.enum([
	"front",
	"side",
	"top",
	"cylinder",
	"uv",
]);
const factor = z.number().min(0).max(1);
export const surfaceTexture = z
	.strictObject({
		name: z.string().trim().min(1).max(80),
		baseColor: assetId,
		normal: assetId.optional(),
		roughnessMap: assetId.optional(),
		roughness: factor,
		normalScale: z.number().min(0).max(2),
		tint: z.tuple([factor, factor, factor]).optional(),
		projection: textureProjection,
		uv: assetId.optional(),
		repeat: z.number().min(0.01).max(100),
		clamp: z.boolean().optional(),
	})
	.refine(
		(t) => (t.projection === "uv") === !!t.uv,
		"UV の指定を確認してください",
	);
export type SurfaceTexture = z.infer<typeof surfaceTexture>;
export type TextureBindings = Record<string, SurfaceTexture>;
