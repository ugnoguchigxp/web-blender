import type { Assistant } from "../../api/modules/scene/assistant";
import type { Change } from "../../shared/schemas/scene";
import type { EvaluationCase } from "./cases";

const creations: Record<string, string> = {
	"create-box": 'units("mm")\nblock = box(20,30,8,z0=0)',
	"create-cylinder": 'units("mm")\npin = cyl(8,20,segs=64,z0=6)',
	"create-through-hole":
		'units("mm")\n_hole = cyl(3,8,segs=48)\nplate = box(30,24,6,z0=0) | cut(_hole,at=(0,0,3))',
	"create-open-tray":
		'units("mm")\ntray = box(40,30,14,z0=0) | shell(2,open_top=true)',
	"create-contact":
		'units("mm")\nbase = box(30,24,6,z0=0)\nrest = box(20,30,2) | rot(90,0,0) | move(0,-1,15) | rot(-15,0,0) | move(0,0,6)',
};

// Fixture answers exercise the same application path without using a paid API.
export function fixedAssistant(spec: EvaluationCase): Assistant {
	return {
		model: "fixture-response",
		async suggest({ request, scene }, signal) {
			const source = creations[spec.id];
			const part = request.selectedId;
			const params = (scene as { params: Record<string, number> }).params;
			let change: Change;
			if (source) change = { type: "replace", source };
			else if (spec.group === "cancel" && spec.stopAt === "request") {
				await new Promise<never>((_, reject) => {
					if (signal.aborted) reject(signal.reason);
					else
						signal.addEventListener("abort", () => reject(signal.reason), {
							once: true,
						});
				});
				throw new Error("Cancelled fixture returned");
			} else if (spec.id === "edit-only-width")
				change = {
					type: "scale",
					part: part ?? "base",
					factors: [100 / 90, 1, 1],
				};
			else if (spec.id === "cancel-scope")
				change = { type: "params", values: { width: 102 } };
			else if (spec.id === "edit-absolute-angle")
				change = { type: "params", values: { angle: 5 } };
			else if (spec.id === "edit-after-reorder")
				change = {
					type: "translate",
					part: part ?? "tray",
					deltaMm: [0, 0, 30],
				};
			else if (
				[
					"edit-rear-right",
					"conflict-relative-position",
					"conflict-rename",
					"cancel-during-edit",
				].includes(spec.id)
			)
				change = {
					type: "translate",
					part: part ?? "lip",
					deltaMm: [
						spec.id === "edit-rear-right" ||
						spec.id === "conflict-relative-position"
							? -2
							: 2,
						0,
						0,
					],
				};
			else
				change = {
					type: "params",
					values: { angle: (params.angle ?? 15) - 5 },
				};
			return { change, expectations: [] };
		},
	};
}
