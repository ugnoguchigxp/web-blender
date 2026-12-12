import type { CandidatePayload } from "../../api/modules/scene/candidate-data";
import { compareParts } from "../../api/modules/scene/design";
import { evaluate } from "../../api/modules/scene/engine";
import { meshes, sameShape } from "../../api/modules/scene/mesh";
import type { Scene, Vec } from "../../shared/schemas/scene";
import { glbProbe, throughHole } from "../geometry";
import type { Geometry } from "./cases";

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);
const near = (a: Vec | undefined, b: Vec) =>
	a?.every((n, i) => Math.abs(n - (b[i] ?? 0)) <= 0.05) ?? false;

export async function verifyGeometry(
	expected: Geometry,
	before: Scene,
	beforeGlb: Buffer,
	candidate: CandidatePayload,
	candidateGlb: Buffer,
	selectedId: string | null,
) {
	const failures: string[] = [];
	// Recheck the materialized source with the evaluator's conditions independently
	// of the checks the model included, then compare that geometry to the preview.
	const actual = await evaluate(candidate.source, expected.checks, {
		enforceChecks: false,
	});
	for (const check of actual.report.checks) {
		if (!check.passed) failures.push(JSON.stringify(check));
	}
	if (
		expected.names &&
		!same(Object.keys(actual.report.parts).sort(), expected.names.toSorted())
	)
		failures.push("Wrong set of named parts");
	if (
		expected.bottom &&
		!near(
			actual.report.parts[expected.bottom.part]?.bottomCenter,
			expected.bottom.mm,
		)
	)
		failures.push("Bottom center moved or is at the wrong coordinates");
	if (expected.volume) {
		const { part, mm3, toleranceMm3 } = expected.volume;
		const volume = actual.report.parts[part]?.volume;
		if (volume === undefined || Math.abs(volume - mm3) > toleranceMm3)
			failures.push("Solid volume outside the expected range");
	}
	if (expected.isolated && !actual.report.isolated.includes(expected.isolated))
		failures.push("Part still contacts the assembly");
	if (expected.bore && !throughHole(await glbProbe(candidateGlb), 0, 0, 3))
		failures.push(
			"The bore is not centered or does not have the expected diameter",
		);

	const candidateMeshes = meshes(candidateGlb);
	const asCompared = {
		ids: candidate.design.partIds,
		parts: actual.report.parts,
		pivots: candidate.design.pivots,
	};
	const previewDiff = compareParts(
		{ ...asCompared, meshes: candidateMeshes },
		{ ...asCompared, meshes: actual.partMeshes },
	);
	if (previewDiff.length)
		failures.push("The candidate GLB disagrees with the checked source");
	if (selectedId) {
		const differences = compareParts(
			{
				ids: before.partIds,
				parts: before.report.parts,
				pivots: before.pivots,
				meshes: meshes(beforeGlb),
			},
			{ ...asCompared, meshes: candidateMeshes },
		);
		if (differences.some((difference) => difference.id !== selectedId))
			failures.push("At least one out-of-scope part changed");
		if (!Object.values(candidate.design.partIds).includes(selectedId))
			failures.push("The selected part lost its stable identity");
	}
	if (expected.delta) {
		const { part, mm } = expected.delta;
		const sourcePart = before.report.parts[part];
		const movedPart = actual.report.parts[part];
		const expectedMin = sourcePart?.bbox_min.map((n, i) => n + (mm[i] ?? 0)) as
			| Vec
			| undefined;
		const expectedMax = sourcePart?.bbox_max.map((n, i) => n + (mm[i] ?? 0)) as
			| Vec
			| undefined;
		if (
			!expectedMin ||
			!expectedMax ||
			!near(movedPart?.bbox_min, expectedMin) ||
			!near(movedPart?.bbox_max, expectedMax)
		)
			failures.push("The part did not move by the requested amount");
		const old = meshes(beforeGlb).get(part);
		const next = candidateMeshes.get(part);
		if (
			!old ||
			!next ||
			old.material !== next.material ||
			!sameShape(old, next)
		)
			failures.push("The translated part changed shape or material");
	}
	return { failures, checks: actual.report.checks };
}
