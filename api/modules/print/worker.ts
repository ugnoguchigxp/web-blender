import { StudioError } from "../scene/document";
import type { OutputPlan } from "./check";
import { printBytes, sha, verifiedGeometry } from "./formats";
import { type InspectInput, inspect } from "./inspect";

function generate(input: InspectInput, output: OutputPlan) {
	const parts = verifiedGeometry(input.glb, input.model, input.tolerance);
	if (
		sha(JSON.stringify(parts)) !== output.geometryHash ||
		parts.length !== output.units.length
	)
		throw new StudioError("版の形状が一致しません。再検査してください", 409);
	let total = 0;
	return output.units.map(({ name, pose, partId }, i) => {
		const part = parts[i];
		if (!part || part.name !== name || input.partIds[name] !== partId)
			throw new StudioError("部品が検査記録と一致しません", 409);
		const data = printBytes(part, pose, input.tolerance);
		total += data.stl.byteLength + data["3mf"].byteLength;
		if (total > 32 * 1024 * 1024)
			throw new StudioError("印刷ファイルが合計 32 MiB を超えました");
		return data;
	});
}

process.on("disconnect", () => process.exit(0));
process.once(
	"message",
	async ({ input, output }: { input: InspectInput; output?: OutputPlan }) => {
		try {
			process.send?.({
				result: output
					? generate(input, output)
					: await inspect(input, (progress) => process.send?.({ progress })),
			});
		} catch (e) {
			process.send?.({
				status: e instanceof StudioError ? e.status : 422,
				error:
					e instanceof Error
						? e.message.slice(0, 200)
						: "印刷形状の検査に失敗しました",
			});
		}
	},
);
