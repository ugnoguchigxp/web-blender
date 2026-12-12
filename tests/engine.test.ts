import { expect, test } from "bun:test";
import { modify, parameters } from "../api/modules/scene/document";
import { evaluate } from "../api/modules/scene/engine";
import { expectations } from "../shared/schemas/scene";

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
