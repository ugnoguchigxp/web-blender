import { z } from "zod";
import { serve } from "../api/app/server";
import type { Assistant } from "../api/modules/scene/assistant";
import { StudioError } from "../api/modules/scene/document";

const sceneContext = z.object({
	revision: z.number(),
	source: z.string(),
	partIds: z.record(z.string(), z.string()),
});

const assistant: Assistant = {
	model: "browser-fixture",
	async suggest({ request, scene }) {
		const { revision, source, partIds } = sceneContext.parse(scene);
		if (revision !== request.baseRevision || !request.view || !request.image)
			throw new StudioError(
				"Expected the browser view from the requested revision",
				503,
			);
		const part = request.selectedId;
		if (!part || !request.selectedOnly)
			throw new StudioError(
				"Expected a request scoped to one selected part",
				503,
			);
		if (part === partIds.rest)
			return {
				change: { type: "rotate", part, degrees: [5, 0, 0], pivot: "bottom" },
				expectations: [
					{
						kind: "slope",
						part,
						axis: "y",
						zMm: [20, 70],
						degrees: 10,
						toleranceDeg: 0.1,
					},
				],
			};
		if (part === partIds.lip)
			return {
				change: { type: "translate", part, deltaMm: [1, 0, 0] },
				expectations: [],
			};
		const modified =
			part === partIds.plate
				? source.replace("drill = cyl(2, 8,", "drill = cyl(3, 8,")
				: part === partIds.tray
					? source.replace("shell(3, open_top=true)", "shell(4, open_top=true)")
					: source;
		if (source === modified)
			throw new StudioError("The modeled fixture has changed", 503);
		return { change: { type: "replace", source: modified }, expectations: [] };
	},
};

if (import.meta.main) await serve(assistant);
