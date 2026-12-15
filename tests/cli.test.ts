import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

function cli(args: string[], input = "", port = "bad-port") {
	const child = spawnSync(process.execPath, ["cli/wb.ts", ...args], {
		input,
		encoding: "utf8",
		env: { ...process.env, WB_PORT: port },
	});
	return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}
test("offline help and check ignore network configuration", () => {
	const help = cli(["help"]);
	expect(help.status).toBe(0);
	expect(help.stdout).toContain("Usage");
	const result = cli(["check", "-"], "a=box(1,2,3)");
	expect(result.status).toBe(0);
	expect(JSON.parse(result.stdout).report.parts.a.size).toEqual([1, 2, 3]);
});
test("invalid network configuration, duplicate flags and malformed input give JSON diagnostics", () => {
	const repeated = cli(
		["edit", "-", "--base", "2", "--base", "1"],
		'{"type":"restore","revision":1}',
	);
	expect(repeated.status).toBe(2);
	expect(JSON.parse(repeated.stdout).error).toContain("重複");
	for (const args of [
		["scene"],
		["check", "-", "--base", "1"],

		["edit", "-", "--base", "1"],
	]) {
		const result = cli(args, "{");
		expect(result.status).toBe(2);
		expect(JSON.parse(result.stdout).status).toBe(400);
	}
});
test("stdin is bounded in bytes and failed expectations are evaluation errors", () => {
	const big = cli(
		["edit", "-", "--base", "1"],
		`${" ".repeat(262145)}{}`,
		"4318",
	);
	expect(big.status).toBe(2);
	expect(JSON.parse(big.stdout).error).toContain("大きすぎ");
	const bad = cli(
		["check", "-", "--expect", "examples/stand.json"],
		readFileSync("examples/stand.forma", "utf8").replace(
			"angle = 15",
			"angle = 30",
		),
		"4318",
	);
	expect(bad.status).toBe(1);
	expect(JSON.parse(bad.stdout).status).toBe(422);
});

test("offline FDM checks preserve unknown support, reject zero requirements and malformed profiles", () => {
	const args = ["check", "examples/tray.forma", "--print", "-"];
	const result = cli(args, "{}");
	expect(result.status).toBe(0);
	expect(
		JSON.parse(result.stdout).report.print.slice.supportGenerated,
	).toBeNull();
	const zero = cli(args, '{"objective":"requireZero"}');
	expect(zero.status).toBe(1);
	expect(JSON.parse(zero.stdout).detail.report.print.verdict).toBe("unknown");
	expect(cli(args, '{"profile":{"lineWidthMm":0}}').status).toBe(2);
});
