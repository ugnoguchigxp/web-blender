import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { checkPrint } from "../api/modules/print/check";
import {
	designPoint,
	printBytes,
	read3mf,
	sha,
	verifiedGeometry,
} from "../api/modules/print/formats";
import { partIds } from "../api/modules/scene/design";
import { evaluate, exportModel } from "../api/modules/scene/engine";
import { printOptions, zeroUnavailable } from "../shared/schemas/print";
import { expectations } from "../shared/schemas/scene";

setDefaultTimeout(20000);
const source = (expr: string) => `units("mm")\nbody = ${expr}\n`;
const tee = source("box(8,10,20,z0=0) | add(box(40,10,4,z0=20))");
const upright = { mode: "fixed", rotation: [0, 0, 0, 1] };
async function target(text: string, checks: unknown = []) {
	const item = await evaluate(text, expectations.parse(checks));
	return { ...item, partIds: partIds({}, Object.keys(item.report.parts), 1) };
}
const inspect = (
	item: Awaited<ReturnType<typeof target>>,
	options: unknown = {},
) => checkPrint(item, printOptions.parse(options), crypto.randomUUID());
test("20 mm cube has six equal contacts, no overhangs, and unknown slicer evidence", async () => {
	const item = await target(source("box(20,20,20) | move(54,-3,0)"), [
		{ kind: "span", axis: "x", mm: 20, part: "body", toleranceMm: 0.01 },
	]);
	const result = await inspect(item);
	expect(result.units[0]?.poses).toHaveLength(6);
	for (const p of result.units[0]?.poses ?? []) {
		expect(p.contactAreaMm2).toBeCloseTo(400, 5);
		expect(p.floatingRegions).toBe(0);
		expect(p.peakRiskAreaMm2).toBe(0);
		expect(p.steepAreaMm2).toBe(0);
	}
	expect(result.units[0]?.sampledWallMm).toBeCloseTo(20, 4);
	expect(result.slice).toMatchObject({
		status: "notRun",
		supportGenerated: null,
		supportMassG: null,
	});
	const blocked = await inspect(item, { objective: "requireZero" });
	expect(blocked.verdict).toBe("unknown");
	expect(blocked.blockers).toContain(zeroUnavailable);
	const bed = await inspect(item, {
		profile: { bedMm: [21, 21, 100], marginMm: 1 },
	});
	expect(bed.units[0]?.preferred).toBeNull();
	expect(bed.units[0]?.poses[0]?.findings[0]?.code).toBe("OUT_OF_BOUNDS");
});
test("T fixture compares both arms and preserves its protected upper face", async () => {
	const item = await target(tee);
	const hash = sha(item.glb);
	const result = await inspect(item);
	const unit = result.units[0];
	const [a, b] = unit?.poses ?? [];
	expect(a?.contactAreaMm2).toBeCloseTo(80, 3);
	expect(a?.peakRiskAreaMm2).toBeCloseTo(316, 2);
	expect(a?.floatingRegions).toBe(0);
	expect(a?.findings.filter((f) => f.code === "OVERHANG")).toHaveLength(2);
	expect(a?.findings[0]?.layerIndex).toBe(100);
	expect(a?.findings[0]?.designPointMm?.[2]).toBeCloseTo(20.1, 4);
	expect(b?.contactAreaMm2).toBeCloseTo(400, 3);
	expect(b?.peakRiskAreaMm2).toBe(0);
	expect(unit?.preferred).toBe("-Z");
	const guarded = await inspect(item, {
		protectedFaces: [{ part: "body", pointMm: [3, 1, 24], normal: [0, 0, 1] }],
	});
	expect(guarded.units[0]?.poses[1]?.excluded).toBe(true);
	expect(guarded.units[0]?.preferred).not.toBe("-Z");
	expect(guarded.blockers).toEqual([]);
	expect(sha(item.glb)).toBe(hash);
});
test("layer support uses both landings, bridge limit and cantilevers", async () => {
	for (const [gap, wall] of [
		[8, true],
		[12, true],
		[8, false],
	] as const) {
		const item = await target(
			source(
				`box(4,10,10,z0=0) | move(${-gap / 2 - 2},0,0) | add(box(${gap + 8},10,2,z0=10))${wall ? ` | add(box(4,10,10,z0=0), at=(${gap / 2 + 2},0,0))` : ""}`,
			),
		);
		const check = await inspect(item, {
			orientation: upright,
			profile: { bridgeMm: 10 },
		});
		const p = check.units[0]?.poses[0];
		const bridge = p?.findings.find((f) => f.code === "BRIDGE");
		if (!wall) {
			expect(p?.bridgeCount).toBe(0);
			expect(p?.peakRiskAreaMm2).toBeGreaterThan(0);
			continue;
		}
		expect(bridge?.distanceMm).toBeCloseTo(gap, 3);
		expect(bridge?.severity).toBe(gap < 10 ? "info" : "warning");
		if (gap === 8)
			expect(
				(
					await inspect(item, { orientation: upright })
				).units[0]?.poses[0]?.findings.some(
					(f) => f.code === "BRIDGE" && f.severity === "unknown",
				),
			).toBe(true);
	}
});
test("a floating island stays unsupported until joined, sealed voids and thin walls are reported", async () => {
	const floating = await inspect(
		await target(
			source(
				"box(4,4,12,z0=0) | add(box(4,4,6,z0=6), at=(12,0,0)) | add(box(16,4,2,z0=12),at=(6,0,0))",
			),
		),
		{ orientation: upright },
	);
	const p = floating.units[0]?.poses[0];
	expect(p?.findings.find((f) => f.code === "FLOATING")?.layerIndex).toBe(30);
	expect(p?.floatingRegions).toBe(30);
	expect(p?.excluded).toBe(true);
	const cavity = await inspect(
		await target(source("box(12,12,12) | cut(box(10,10,10))")),
		{ orientation: upright, profile: { minWallMm: 1.5 } },
	);
	expect(cavity.findings.map((f) => f.code)).toContain("TRAPPED_SUPPORT");
	expect(cavity.findings.map((f) => f.code)).toContain("THIN_WALL");
	const gap = await inspect(
		await target(
			`${source("box(4,4,12)")}other = box(4,4,12) | move(4.2,0,0)\n`,
		),
		{ orientation: upright },
	);
	expect(
		gap.findings.find((f) => f.code === "CLEARANCE")?.distanceMm,
	).toBeCloseTo(0.2, 4);
	expect(gap.verdict).toBe("unknown");
});
test("44/45/46 degree boundary and line contact use horizontal slope", async () => {
	for (const angle of [44, 45, 46]) {
		const item = await target(source(`box(16,10,2) | rot(0,${angle},0)`));
		const p = (await inspect(item, { orientation: upright })).units[0]
			?.poses[0];
		expect(p?.contactAreaMm2).toBe(0);
		expect(p?.excluded).toBe(true);
		// The downward face of the narrow end is also below 45 degrees at 46.
		expect(p?.steepAreaMm2).toBeCloseTo(
			angle === 44 ? 160 : angle === 45 ? 0 : 20,
			2,
		);
	}
});
test("per-part stand analysis keeps the original 15 degree assembly and distinguishes edge contact", async () => {
	const item = await target(
		await Bun.file("examples/stand.forma").text(),
		await Bun.file("examples/stand.json").json(),
	);
	const check = await inspect(item, { unitMode: "separate" });
	expect(check.units).toHaveLength(3);
	const areas = check.findings
		.filter((f) => f.code === "JOINT")
		.map((f) => f.areaMm2)
		.sort();
	expect(areas).toHaveLength(2);
	expect(areas[0]).toBe(0);
	// Four 2 mm round corners, each inscribed with four equal segments.
	expect(areas[1]).toBeCloseTo(
		70 * 5 - 4 * 2 ** 2 + 16 * 2 * Math.sin(Math.PI / 8),
		4,
	);
	expect(
		check.units.find((u) => u.name === "rest")?.poses[0]?.contactAreaMm2,
	).toBe(0);
	expect(item.report.checks.every((c) => c.passed)).toBe(true);
	const single = await inspect(item, {
		unitMode: "single",
		orientation: upright,
	});
	expect(single.blockers[0]).toContain("一体");
});
test("3MF and STL round trip the plate and tray with rigid transforms, reject unit and geometry mismatch", async () => {
	for (const name of ["plate", "tray"]) {
		const item = await target(
			await Bun.file(`examples/${name}.forma`).text(),
			name === "tray"
				? [
						{
							kind: "tray",
							part: name,
							bottomMm: 3,
							wallMm: 3,
							toleranceMm: 0.1,
						},
					]
				: [-32, 32].flatMap((x) =>
						[-16, 16].map((y) => ({
							kind: "hole",
							part: name,
							centerMm: [x, y],
							diameterMm: 4,
							toleranceMm: 0.1,
						})),
					),
		);
		const model = await exportModel(item.source, "3mf");
		const [part] = verifiedGeometry(item.glb, model);
		const result = await inspect(item);
		const pose = result.units[0]?.poses[2];
		if (!part || !pose) throw Error("missing part");
		const bytes = printBytes(part, pose);
		const copy = read3mf(bytes["3mf"]).get(name);
		if (!copy) throw Error("missing copy");
		expect(Math.min(...copy.points.map((p) => p[2]))).toBe(0);
		expect(copy.faces).toEqual(part.faces);
		for (const [i, v] of copy.points.entries())
			for (const [j, n] of designPoint(v, pose).entries())
				expect(n).toBeCloseTo(part.points[i]?.[j] ?? NaN, 5);
		expect(bytes.stl.readUInt32LE(80)).toBe(part.faces.length);
		const z: number[] = [];
		for (let i = 104; i < bytes.stl.length; i += 50)
			z.push(...[i, i + 12, i + 24].map((k) => bytes.stl.readFloatLE(k)));
		expect(Math.min(...z)).toBe(0);
		expect(Math.max(...z)).toBeCloseTo(pose.sizeMm[2], 4);
		const path = "3D/3dmodel.model",
			xml = strFromU8(unzipSync(model)[path] ?? new Uint8Array());
		for (const bad of [
			xml.replace("millimeter", "meter"),
			xml.replace(/<triangle [^>]+\/>/, ""),
			xml.replace("<item ", '<item transform="0" '),
		]) {
			expect(() =>
				verifiedGeometry(item.glb, zipSync({ [path]: strToU8(bad) })),
			).toThrow();
		}
	}
});
test("safety limits leave evidence unknown and invalid profiles are rejected", async () => {
	const ledge = await inspect(
		await target(source("box(4,4,10,z0=0) | add(box(8,4,0.06,z0=4.01))")),
		{ orientation: upright },
	);
	expect(
		ledge.units[0]?.poses[0]?.findings.some(
			(f) => f.code === "THIN_WALL" && f.severity === "unknown",
		),
	).toBe(true);
	expect(printOptions.safeParse({ profile: { layerMm: 0 } }).success).toBe(
		false,
	);
	expect(
		printOptions.safeParse({
			orientation: { mode: "fixed", rotation: [1, 0, 0, 1] },
		}).success,
	).toBe(false);
	const result = await inspect(await target(source("box(5,5,80)")), {
		profile: { layerMm: 0.01 },
		orientation: upright,
	});
	expect(result.verdict).toBe("unknown");
	expect(result.units[0]?.poses[0]?.incomplete).toBe(true);
});
