import { expect, setDefaultTimeout, test } from "bun:test";
import { modify, parameters } from "../api/modules/scene/document";
import { evaluate } from "../api/modules/scene/engine";
import { createEngineProcesses } from "../api/modules/scene/engine-process";
import { expectations } from "../shared/schemas/scene";

// This suite runs the real geometry subprocess several times per test.
setDefaultTimeout(30_000);

const source = await Bun.file("examples/stand.forma").text();
const checks = expectations.parse(await Bun.file("examples/stand.json").json());
test("only simple non-repeated scalar assignments are editable", () => {
	expect(parameters("a=3\na=4\nb = 2 * a\nc=1 # hi\nd = -2.5")).toEqual({
		c: 1,
		d: -2.5,
	});
	expect(() =>
		modify(source, {}, { type: "params", values: { panel: 3 } }),
	).toThrow();
	expect(
		modify(source, {}, { type: "params", values: { angle: 5 } }).source,
	).toBe(source.replace("angle = 15", "angle = 5"));
});
test("real scene: measured slope, part contacts, output nodes and unit conversion", async () => {
	const { report, glb, png } = await evaluate(source, checks);
	expect(report.checks.map((c) => c.passed)).toEqual([true, true, true, true]);
	expect(report.checks[3]?.actual).toBeCloseTo(15, 3);
	expect(report.isolated).toEqual([]);
	expect(glb.toString("ascii", 0, 4)).toBe("glTF");
	const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
	expect(json.nodes.map((n: { name: string }) => n.name).sort()).toEqual([
		"base",
		"lip",
		"rest",
	]);
	const axis = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
	expect(axis.max[0]).toBeCloseTo(0.045, 6);
	expect(axis.max[1]).toBeCloseTo(0.006, 6);
	expect(png.toString("ascii", 1, 4)).toBe("PNG");
});
test("isolated parts are measurable even when strict passes, expected contact fails", async () => {
	const floating = source.replace("z0=floor", "z0=floor + 10");
	expect((await evaluate(floating)).report.isolated).toContain("lip");
	await expect(evaluate(floating, checks)).rejects.toThrow("条件");
});
test("wrong direction, upright and missing section cannot pass the slope check", async () => {
	for (const angle of [-15, 0, 80]) {
		const script = source.replace("angle = 15", `angle = ${angle}`);
		await expect(evaluate(script, checks)).rejects.toThrow("条件");
	}
	const edited =
		source +
		"\nsection(rest, 20)\nsection(rest, 70)\nrest = rest | move(0,0,200)";
	await expect(
		evaluate(
			edited,
			checks.filter((c) => c.kind === "slope"),
		),
	).rejects.toThrow("条件");
});
test("example geometry includes four through holes and an open tray", async () => {
	for (const [name, loops] of [
		["plate", 5],
		["tray", 2],
	] as const) {
		const { report } = await evaluate(
			await Bun.file(`examples/${name}.forma`).text(),
		);
		expect(report.queries[0]).toContain(`loops=${loops} `);
		expect(Object.keys(report.parts)).toEqual([name]);
	}
});
test("reject unsupported units, unmeasured instances, empty and malformed source", async () => {
	for (const src of [
		'units("m")\na=box(1,1,1)',
		"a=box(1,1,1)\ninst(a,at=(4,0,0))",
		"x=42",
		"a=bogus(1)",
	])
		await expect(evaluate(src)).rejects.toThrow();
});

test("parameter edits keep small numbers editable and preserve source formatting", () => {
	const s = "  tiny= 0.5 # ratio\r\na=box(1,1,1)\r\n";
	const next = modify(s, {}, { type: "params", values: { tiny: 1e-7 } });
	expect(next.source).toBe(s.replace("0.5", "1e-7"));
	expect(parameters(next.source)).toEqual({ tiny: 1e-7 });
	expect(parameters("angle=2\nangle=3\ncount=3e+2\nwidth=1e999")).toEqual({
		count: 300,
	});
});
test("slope requires distinguishable cross sections and a visible part", async () => {
	const check = {
		kind: "slope",
		axis: "x",
		degrees: 0,
		toleranceDeg: 1,
	} as const;
	await expect(
		evaluate("a=box(4,4,4)", [{ ...check, part: "a", zMm: [0, 0.00001] }]),
	).rejects.toThrow();
	await expect(
		evaluate("a=box(4,4,4)\n_helper=box(3,3,3)", [
			{ ...check, part: "helper", zMm: [0, 1] },
		]),
	).rejects.toThrow();
});

test("only top-level scalar assignments are exposed, even with multiline keywords or semicolons", async () => {
	const source =
		'width=4\nheight=2; width=5\nx=cyl(width,height,\n  segs=12\n) | group("flat #[")\na=.25\nb=1.';
	expect((await evaluate(source)).report.parts.x?.size[2]).toBe(2);
	expect(parameters(source)).toEqual({ a: 0.25, b: 1 });
	expect(() =>
		modify(source, {}, { type: "params", values: { segs: 6 } }),
	).toThrow();
});

test("a section is remeasured after the source moves the part", async () => {
	const tray = await Bun.file("examples/tray.forma").text();
	const initial = await evaluate(tray);
	const edit = modify(tray, initial.report.parts, {
		type: "translate",
		part: "tray",
		deltaMm: [0, 0, 30],
	});
	const { report } = await evaluate(edit.source);
	expect(report.parts.tray?.bbox_min[2]).toBe(30);
	expect(report.queries).toHaveLength(1);
	expect(report.queries[0]).toContain("loops=0 ");
});

test("a warm engine isolates geometry, errors and concurrent requests, then closes", async () => {
	const processes = createEngineProcesses();
	const tray = await Bun.file("examples/tray.forma").text();
	try {
		const original = await evaluate(source, checks, { processes });
		await expect(
			evaluate('units("mm")\nother = rest', [], { processes }),
		).rejects.toThrow();
		const [changed, again] = await Promise.all([
			evaluate(tray, [], { processes }),
			evaluate(source, checks, { processes }),
		]);
		expect(Object.keys(changed.report.parts)).toEqual(["tray"]);
		expect(again.report).toEqual(original.report);
		expect(again.glb).toEqual(original.glb);
		expect(again.png).toEqual(original.png);
		expect((await evaluate(source, checks, { processes })).report).toEqual(
			original.report,
		);
	} finally {
		await processes.close();
	}
	await expect(evaluate(source, checks, { processes })).rejects.toThrow("停止");
});

test("aborting an in-flight engine kills only its child and a later edit succeeds", async () => {
	const processes = createEngineProcesses();
	const stop = new AbortController();
	try {
		const job = processes.run(
			{ source, steps: [], requested: [], allowEmpty: false, glb: "", png: "" },
			stop.signal,
		);
		stop.abort();
		await expect(job).rejects.toThrow("中断");
		const result = await evaluate(source, checks, { processes });
		expect(result.report.checks.every((c) => c.passed)).toBe(true);
	} finally {
		await processes.close();
	}
});
