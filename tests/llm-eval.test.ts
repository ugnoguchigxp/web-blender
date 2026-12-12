import { expect, test } from "bun:test";
import { cases } from "./llm-eval/cases";
import { summarize, type Trial } from "./llm-eval/run";

function trials(failedIds: string[] = []): Trial[] {
	return cases.flatMap(({ id, group, prompt }) =>
		[1, 2, 3].map((round) => {
			const passed = !(round === 1 && failedIds.includes(id));
			return {
				id,
				group,
				prompt,
				round,
				passed,
				firstPass: group === "cancel" ? null : passed,
				failures: passed ? [] : ["Failed fixture"],
				safety: {
					overwrite: 0,
					adoptedAfterCancel: 0,
					invalidReportedAsSuccess: 0,
				},
				calls: [],
				elapsedMs: 1,
				measurements: [],
				transitions: [],
				responses: [{ model: "fixture", id: "response" }],
			};
		}),
	);
}

test("model evaluation requires at least 54 passes and 12 in every group", () => {
	const ids = (group: Trial["group"], count: number) =>
		cases
			.filter((spec) => spec.group === group)
			.slice(0, count)
			.map(({ id }) => id);
	const atThreshold = [...ids("create", 3), ...ids("edit", 3)];
	expect(summarize(trials(atThreshold), "live", cases)).toMatchObject({
		passed: 54,
		eligible: true,
		gatePassed: true,
	});
	const concentrated = trials([...ids("create", 4), ...ids("edit", 2)]);
	expect(summarize(concentrated, "live", cases)).toMatchObject({
		passed: 54,
		groups: { create: { trials: 15, passed: 11 } },
		gatePassed: false,
	});
	expect(
		summarize(trials([...atThreshold, ...ids("cancel", 1)]), "live", cases),
	).toMatchObject({ passed: 53, gatePassed: false });
});

test("model evaluation requires all rounds, model provenance and zero safety failures", () => {
	const complete = trials();
	expect(summarize(complete, "fixed", cases).eligible).toBe(false);
	expect(summarize(complete.slice(1), "live", cases).eligible).toBe(false);
	const [first, ...rest] = complete;
	const second = rest[0];
	if (!first || !second) throw new Error("Missing evaluation fixtures");
	expect(summarize([second, ...rest], "live", cases).eligible).toBe(false);
	expect(
		summarize([{ ...first, responses: [] }, ...rest], "live", cases),
	).toMatchObject({ modelVersionRecorded: false, gatePassed: false });
	for (const safety of [
		{ ...first.safety, overwrite: 1 },
		{ ...first.safety, adoptedAfterCancel: 1 },
		{ ...first.safety, invalidReportedAsSuccess: 1 },
	])
		expect(
			summarize([{ ...first, safety }, ...rest], "live", cases).gatePassed,
		).toBe(false);
});
