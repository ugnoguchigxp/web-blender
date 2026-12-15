import { parseArgs } from "node:util";
import { z } from "zod";
import { checkPrint } from "../api/modules/print/check";
import { sha } from "../api/modules/print/formats";
import { partIds } from "../api/modules/scene/design";
import { StudioError } from "../api/modules/scene/document";
import { evaluate } from "../api/modules/scene/engine";
import { inputLimit, readText } from "../api/modules/scene/io";
import { defaultPort, localAddress } from "../shared/origin";
import { progressReport } from "../shared/schemas/activity";
import { adoption, candidateId, proposal } from "../shared/schemas/candidate";
import {
	type PrintRun,
	type PrintSelection,
	printHash,
	printOptions,
	selectPrint,
} from "../shared/schemas/print";
import {
	edit,
	expectations,
	select,
	sourceText,
} from "../shared/schemas/scene";

const usage = `Usage: bun run wb <command>
  check FILE|- [--expect FILE] [--print FILE]   Evaluate locally without saving
  print-check --revision N [--profile fdm | --print FILE] [--id UUID]
  print-export DIR --revision N --run UUID [--layout SHA256 | --poses +Z,-X,...]
  scene                                 Read source, revision, selection, measurements
  select PART --base N                  Share selection (use - to clear)
  progress "MESSAGE" --base N           Share a short public work update in the Web UI
  edit FILE|- --base N [--expect FILE] [--only PART,...]  Apply one JSON operation
  apply FILE|- --base N [--expect FILE] [--only PART,...] Replace the Forma script
  propose FILE|- --base N [--expect FILE] [--only PART,...] [--id UUID]  Create a preview
  candidates                            List recent previews
  candidate ID                          Inspect a preview
  adopt ID --hash SHA256                Save the inspected preview
  cancel ID                             Stop evaluation
  discard ID                            Discard a preview
  rebase ID --base N [--id UUID]         Evaluate another preview on the current revision
  export DIR --revision N               Write the exact GLB and PNG to a new directory
  help                                  Print this reference
The shared editor uses http://127.0.0.1:${defaultPort} by default (WB_PORT). Input "-" reads stdin.
See README.md and docs/llm.md for the operations and verification workflow.`;

async function input(file: string) {
	const stream = file === "-" ? Bun.stdin.stream() : Bun.file(file).stream();
	return readText(
		stream,
		inputLimit,
		new StudioError("入力が大きすぎます", 400),
	);
}
async function request(path: string, body?: unknown) {
	const { origin } = localAddress();
	const payload = body === undefined ? undefined : JSON.stringify(body);
	if (payload && Buffer.byteLength(payload) > inputLimit)
		throw new StudioError("入力が大きすぎます", 400);
	let response: Response;
	try {
		response = await fetch(`${origin}/api/${path}`, {
			redirect: "error",
			signal: AbortSignal.timeout(45000),
			...(payload === undefined
				? {}
				: {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: payload,
					}),
		});
	} catch {
		throw new StudioError(
			"接続できません。共有エディタの起動と WB_PORT を確認してください: " +
				origin,
			503,
		);
	}
	if (!response.ok) {
		const data = await response.json().catch(() => null);
		throw new StudioError(
			data?.error ?? `HTTP ${response.status}`,
			[400, 404, 409, 422].includes(response.status)
				? (response.status as 400 | 404 | 409 | 422)
				: 503,
			data?.detail,
		);
	}
	return response;
}

async function settings(file?: string) {
	return printOptions.parse(
		file ? JSON.parse(await input(file)) : { profileId: "fdm" },
	);
}
async function sharedPrint(
	cmd: string,
	dir: string | undefined,
	args: Record<string, string | boolean | undefined>,
) {
	const n = z.coerce.number().int().positive().parse(args.revision);
	const runId = z
		.uuid()
		.parse(cmd === "print-check" ? (args.id ?? crypto.randomUUID()) : args.run);
	if (
		args.profile !== undefined &&
		(args.profile !== "fdm" || args.print !== undefined)
	)
		throw new StudioError(usage, 400);
	if (args.layout !== undefined && args.poses !== undefined)
		throw new StudioError(usage, 400);
	const print =
		cmd === "print-check"
			? await settings(args.print as string | undefined)
			: undefined;
	const { sceneId } = await (await request("scene")).json();
	const pin = `?sceneId=${encodeURIComponent(sceneId)}`;
	const path = `print-runs/${runId}`;
	const read = async (): Promise<PrintRun> =>
		(await request(path + pin)).json();
	if (print) {
		const { glbHash, projectId } = await (
			await request(`revisions/${n}${pin}`)
		).json();
		let run: PrintRun = await (
			await request(`print-runs${pin}`, {
				runId,
				revision: n,
				projectId,
				glbHash,
				print,
			})
		).json();
		const until = Date.now() + 180000;
		while (run.status === "running" || run.status === "queued") {
			if (Date.now() > until)
				throw new StudioError("印刷検査の完了を待てませんでした", 503, {
					runId,
				});
			await Bun.sleep(250);
			run = await read();
		}
		if (!run.report || run.report.blockers.length)
			throw new StudioError(
				run.error ?? run.report?.blockers[0] ?? "印刷検査を完了できません",
				422,
				run,
			);
		return run;
	}
	const run = await read();
	if (run.revision !== n || !run.hash || !run.report || !dir)
		throw new StudioError("版と完了した検査を確認してください", 409);
	let selection: PrintSelection | undefined;
	if (args.layout !== undefined) {
		const layout = printHash.parse(args.layout);
		selection = run.selections.find((s) => s.layoutId === layout);
	} else {
		const poses =
			typeof args.poses === "string"
				? args.poses.split(",")
				: run.report.units.map((u) => u.preferred);
		if (poses.some((id) => id === null))
			throw new StudioError(
				"推奨姿勢を決められません。検査結果を確認してください",
			);
		selection = await (
			await request(
				`${path}/select${pin}`,
				selectPrint.parse({ hash: run.hash, poses }),
			)
		).json();
	}
	if (!selection) throw new StudioError("選択済みの配置がありません", 404);
	const { mkdir, writeFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	await mkdir(dir);
	for (const item of selection.files) {
		if (
			!/^(unit\d+\.(3mf|stl)|print\.json)$/.test(item.id) ||
			item.filename !== `scene-r${n}-${item.id}`
		)
			throw new StudioError("印刷ファイル名が不正です", 409);
		const data = Buffer.from(
			await (
				await request(
					`revisions/${n}/print/${runId}/${selection.layoutId}/${item.id}${pin}`,
				)
			).arrayBuffer(),
		);
		if (sha(data) !== item.sha256 || data.length !== item.bytes)
			throw new StudioError("印刷ファイルの内容が一致しません", 409);
		await writeFile(join(dir, item.filename), data, { flag: "wx" });
	}
	return { revision: n, runId, directory: dir, ...selection };
}

async function main() {
	const {
		values,
		tokens,
		positionals: [cmd, file, ...extra],
	} = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			expect: { type: "string" },
			print: { type: "string" },
			profile: { type: "string" },
			run: { type: "string" },
			layout: { type: "string" },
			poses: { type: "string" },
			base: { type: "string" },
			revision: { type: "string" },
			only: { type: "string" },
			id: { type: "string" },
			hash: { type: "string" },
			help: { type: "boolean", short: "h" },
		},
		tokens: true,
		allowPositionals: true,
		strict: true,
	});
	if (!cmd || cmd === "help" || values.help) {
		console.log(usage);
		return;
	}
	const flags = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
	if (new Set(flags).size !== flags.length)
		throw new StudioError("オプションが重複しています", 400);
	const allowed: Record<string, string[]> = {
		scene: [],
		progress: ["base"],
		check: ["expect", "print"],
		"print-check": ["revision", "print", "profile", "id"],
		"print-export": ["revision", "run", "layout", "poses"],
		select: ["base"],
		edit: ["base", "expect", "only"],
		apply: ["base", "expect", "only"],
		propose: ["base", "expect", "only", "id"],
		candidates: [],
		candidate: [],
		adopt: ["hash"],
		cancel: [],
		discard: [],
		rebase: ["base", "id"],
		export: ["revision"],
	};
	if (
		!Object.hasOwn(allowed, cmd) ||
		extra.length ||
		(["scene", "candidates", "print-check"].includes(cmd)
			? file !== undefined
			: !file) ||
		Object.keys(values).some((k) => !allowed[cmd]?.includes(k))
	)
		throw new StudioError(usage, 400);
	if (cmd === "scene") return (await request("scene")).json();
	if (cmd === "print-check" || cmd === "print-export")
		return sharedPrint(cmd, file, values);
	if (cmd === "candidates") return (await request("candidates")).json();
	if (!file) throw new StudioError(usage, 400);
	if (["candidate", "adopt", "cancel", "discard", "rebase"].includes(cmd)) {
		const id = candidateId.parse(file);
		const path = `candidates/${id}`;
		if (cmd === "candidate") return (await request(path)).json();
		const body =
			cmd === "adopt"
				? adoption.parse({ hash: values.hash })
				: cmd === "rebase"
					? {
							baseRevision: z.coerce
								.number()
								.int()
								.positive()
								.parse(values.base),
							id: candidateId.parse(values.id ?? crypto.randomUUID()),
						}
					: {};
		return (await request(`${path}/${cmd}`, body)).json();
	}
	if (cmd === "export") {
		const n = z.coerce.number().int().positive().parse(values.revision);
		const files = await Promise.all(
			["glb", "png"].map(async (ext) => {
				const res = await request(`revisions/${n}/${ext}`);
				return { ext, data: await res.arrayBuffer() };
			}),
		);
		const { mkdir, writeFile } = await import("node:fs/promises");
		const { join } = await import("node:path");
		await mkdir(file);
		for (const item of files)
			await writeFile(join(file, `scene.${item.ext}`), Buffer.from(item.data), {
				flag: "wx",
			});
		return { revision: n, directory: file };
	}
	if ([values.expect, values.print, file].filter((s) => s === "-").length > 1)
		throw new StudioError("標準入力の指定は 1 回までです", 400);
	const checks =
		values.expect === undefined
			? []
			: expectations.min(1).parse(JSON.parse(await input(values.expect)));
	if (cmd === "check") {
		const target = await evaluate(await input(file), checks);
		const { engine, sourceHash, report } = target;
		if (values.print !== undefined) {
			report.print = await checkPrint(
				{ ...target, partIds: partIds({}, Object.keys(report.parts), 1) },
				await settings(values.print),
				crypto.randomUUID(),
			);
			if (report.print.blockers.length)
				throw new StudioError(report.print.blockers.join("、"), 422, {
					engine,
					sourceHash,
					report,
				});
		}
		return { engine, sourceHash, report };
	}
	const baseRevision = z.coerce.number().int().positive().parse(values.base);
	if (cmd === "progress")
		return (
			await request(
				"activity",
				progressReport.parse({ baseRevision, message: file }),
			)
		).json();
	if (cmd === "select")
		return (
			await request(
				"select",
				select.parse({ baseRevision, part: file === "-" ? null : file }),
			)
		).json();
	const data = await input(file);
	const change =
		cmd === "edit" || cmd === "propose"
			? JSON.parse(data)
			: { type: "replace", source: sourceText.parse(data) };
	const body = edit.parse({
		baseRevision,
		actor: "cli",
		change,
		expectations: checks,
		scope: values.only?.split(",").map((name) => name.trim()),
	});
	return (
		await (cmd === "propose"
			? request(
					"candidates",
					proposal.parse({ ...body, id: values.id ?? crypto.randomUUID() }),
				)
			: request("edit", body))
	).json();
}
try {
	const result = await main();
	if (result !== undefined) console.log(JSON.stringify(result));
} catch (e) {
	const error =
		e instanceof z.ZodError
			? new StudioError("入力を確認してください", 400, e.issues)
			: e instanceof StudioError
				? e
				: new StudioError(e instanceof Error ? e.message : String(e), 400);
	console.log(
		JSON.stringify({
			error: error.message,
			status: error.status,
			detail: error.detail,
		}),
	);
	process.exitCode = error.status === 409 ? 3 : error.status === 400 ? 2 : 1;
}
