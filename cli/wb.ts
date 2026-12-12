import { parseArgs } from "node:util";
import { z } from "zod";
import { StudioError } from "../api/modules/scene/document";
import { evaluate } from "../api/modules/scene/engine";
import { inputLimit, readText } from "../api/modules/scene/io";
import { defaultPort, localAddress } from "../shared/origin";
import { adoption, candidateId, proposal } from "../shared/schemas/candidate";
import {
	edit,
	expectations,
	select,
	sourceText,
} from "../shared/schemas/scene";

const usage = `Usage: bun run wb <command>
  check FILE|- [--expect FILE]          Evaluate locally without saving
  scene                                 Read source, revision, selection, measurements
  select PART --base N                  Share selection (use - to clear)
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

async function main() {
	const {
		values,
		tokens,
		positionals: [cmd, file, ...extra],
	} = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			expect: { type: "string" },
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
		check: ["expect"],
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
		(["scene", "candidates"].includes(cmd) ? file !== undefined : !file) ||
		Object.keys(values).some((k) => !allowed[cmd]?.includes(k))
	)
		throw new StudioError(usage, 400);
	if (cmd === "scene") return (await request("scene")).json();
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
	if (values.expect === "-" && file === "-")
		throw new StudioError("標準入力の指定は 1 回までです", 400);
	const checks =
		values.expect === undefined
			? []
			: expectations.min(1).parse(JSON.parse(await input(values.expect)));
	if (cmd === "check") {
		const { engine, sourceHash, report } = await evaluate(
			await input(file),
			checks,
		);
		return { engine, sourceHash, report };
	}
	const baseRevision = z.coerce.number().int().positive().parse(values.base);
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
