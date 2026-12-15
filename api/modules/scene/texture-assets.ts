import { eq } from "drizzle-orm";
import { textureLimit } from "../../../shared/schemas/texture";
import { type AppDatabaseClient, schema } from "../../db";
import { StudioError } from "./document";

const assets = schema.textureAssets;
type Kind = (typeof assets.$inferSelect)["kind"];

export function textureAssets(db: AppDatabaseClient) {
	function get(hash: string, kind: Kind) {
		const row = db.read
			.select()
			.from(assets)
			.where(eq(assets.hash, hash))
			.get();
		if (!row || row.kind !== kind)
			throw new StudioError("テクスチャー素材がありません", 404);
		return row.bytes;
	}
	async function put(kind: Kind, bytes: Buffer) {
		if (!bytes.length || bytes.length > textureLimit)
			throw new StudioError("素材は8 MiB以内にしてください", 400);
		if (kind === "png") {
			try {
				const img = new Bun.Image(bytes, { maxPixels: 4096 * 4096 });
				const { format, width, height } = await img.metadata();
				if (format !== "png" || width > 4096 || height > 4096) throw Error();
				// Check the entire pixel stream. Store the supplied bytes verbatim.
				await img.resize(1, 1).png().bytes();
			} catch {
				throw new StudioError(
					"4096 × 4096 px 以内のPNGを選択してください",
					400,
				);
			}
		} else {
			// 32-byte index digest, followed by one or two little-endian float UV sets.
			if (bytes.length <= 32 || bytes.length % 8)
				throw new StudioError("UV データが不正です", 400);
			for (let i = 32; i < bytes.length; i += 4)
				if (!(Math.abs(bytes.readFloatLE(i)) <= 1e5))
					throw new StudioError("UV 座標が不正です", 400);
		}
		const hash = new Bun.CryptoHasher("sha256")
			.update(kind)
			.update(bytes)
			.digest("hex");
		await db.write.execute((tx) =>
			tx
				.insert(assets)
				.values({ hash, kind, bytes })
				.onConflictDoNothing()
				.run(),
		);
		return { hash };
	}
	return { get, put };
}
