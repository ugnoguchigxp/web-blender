import { z } from "zod";
import { serve } from "../api/app/server";
import type { Assistant } from "../api/modules/scene/assistant";
import { StudioError } from "../api/modules/scene/document";
import { proposalChange } from "../shared/schemas/scene";

const sceneContext = z.object({
	revision: z.number(),
	source: z.string(),
	partIds: z.record(z.string(), z.string()),
});

const assistant: Assistant = {
	model: "browser-fixture",
	async plan({ request }) {
		return {
			requirements: [],
			amendments: [],
			roles: {},
			assumptions: [],
			question:
				!request.newProject && !request.selectedId && !request.parent
					? "変更する部品の番号を教えてください。"
					: undefined,
		};
	},
	async review({ request }) {
		// Keep a new draft in review long enough to observe its in-flight image.
		if (request.newProject) await Bun.sleep(2200);
		return { passed: true, summary: "四面図を確認しました" };
	},
	async suggest({ request, scene }) {
		const { revision, partIds } = sceneContext.parse(scene);
		if (request.newProject) {
			if (
				request.selectedId ||
				request.image ||
				request.view ||
				Object.keys(partIds).length
			)
				throw new StudioError("Unrelated work in new design", 503);
			return {
				change: {
					type: "createProject",
					title: "会話で作ったスタンド",
					source: await Bun.file(
						new URL("../examples/stand.forma", import.meta.url),
					).text(),
				},
				expectations: [{ kind: "contact", a: "base", b: "rest" }],
			};
		}
		if (request.parent) {
			if (request.selectedId || !request.image?.startsWith("data:image/png"))
				throw new StudioError("Expected unselected draft PNG", 503);
			const { params, previous } = z
				.object({
					params: z.object({ angle: z.number() }),
					previous: z
						.object({ params: z.object({ angle: z.number() }) })
						.optional(),
				})
				.parse(scene);
			const angle = previous
				? (previous.params.angle + params.angle) / 2
				: params.angle - 4;
			return {
				change: { type: "params", values: { angle } },
				expectations: [
					{ kind: "bottom", part: "rest", mm: [0, 10, 6], toleranceMm: 0.05 },
					{
						kind: "slope",
						part: "rest",
						degrees: angle,
						axis: "y",
						zMm: [20, 70],
						toleranceDeg: 0.1,
					},
				],
			};
		}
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
		const steps = z
			.object({ steps: z.array(proposalChange) })
			.parse(scene).steps;
		const index = steps.findIndex((s) =>
			part === partIds.plate
				? s.type === "add" && s.name === "drill"
				: part === partIds.tray && s.type === "shell",
		);
		const old = steps[index];
		if (old?.type === "add" && old.sizeMm?.[0] === 4)
			return {
				change: {
					type: "updateStep",
					index,
					step: { ...old, sizeMm: [6, 6, 8] },
				},
				expectations: [-32, 32].flatMap((x) =>
					[-16, 16].map((y) => ({
						kind: "hole" as const,
						part,
						diameterMm: 6,
						centerMm: [x, y] as [number, number],
						toleranceMm: 0.05,
					})),
				),
			};
		if (old?.type === "shell" && old.wallMm === 3)
			return {
				change: { type: "updateStep", index, step: { ...old, wallMm: 4 } },
				expectations: [
					{ kind: "tray", part, wallMm: 4, bottomMm: 4, toleranceMm: 0.05 },
				],
			};
		throw new StudioError("The modeled fixture has changed", 503);
	},
};
if (import.meta.main) await serve(assistant);
