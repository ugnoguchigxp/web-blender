import { parseArgs } from "node:util";
import {
	type AssistantResponse,
	configuredAssistant,
} from "../api/modules/scene/assistant";
import { cases } from "./llm-eval/cases";
import { fixedAssistant } from "./llm-eval/fixed";
import { runTrial, summarize, type Trial } from "./llm-eval/run";

async function main() {
	const { values } = parseArgs({
		options: {
			fixed: { type: "boolean" },
			live: { type: "boolean" },
			case: { type: "string" },
			repeats: { type: "string" },
			jobs: { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	});
	if (values.help || (!values.fixed && !values.live)) {
		console.log(
			"Usage: bun run eval:llm --fixed | --live [--case ID] [--repeats 1..3] [--jobs N]",
		);
		console.log(
			"Live evaluation calls the configured OpenAI model with synthetic fixtures only.",
		);
		return;
	}
	if (values.fixed && values.live)
		throw new Error("Choose one evaluation mode");
	const mode = values.live ? "live" : "fixed";
	const repeats =
		values.repeats === undefined
			? mode === "live"
				? 3
				: 1
			: Number(values.repeats);
	if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3)
		throw new Error("--repeats must be 1 to 3");
	const jobs = Number(values.jobs ?? 1);
	if (!Number.isSafeInteger(jobs) || jobs < 1)
		throw new Error("--jobs must be a positive integer");
	const selectedCases =
		values.case === undefined
			? cases
			: cases.filter((spec) => spec.id === values.case);
	if (!selectedCases.length) throw new Error(`Unknown case: ${values.case}`);

	const schedule = Array.from({ length: repeats }, (_, i) =>
		selectedCases.map((spec) => ({ spec, round: i + 1 })),
	).flat();
	const results = new Array<Trial>(schedule.length);
	let model: string | undefined;
	let next = 0;
	let completed = 0;
	async function worker() {
		for (;;) {
			const index = next++;
			const task = schedule[index];
			if (!task) return;
			const { spec, round } = task;
			const responses: AssistantResponse[] = [];
			const trial = `${spec.id} · round ${round}`;
			const send: typeof fetch = Object.assign(
				async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
					const response = await fetch(input, init);
					if (!response.ok)
						console.error(`${trial} · OpenAI HTTP ${response.status}`);
					return response;
				},
				{ preconnect: fetch.preconnect },
			);
			const assistant =
				mode === "fixed"
					? fixedAssistant(spec)
					: configuredAssistant(process.env, send, (response) =>
							responses.push(response),
						);
			if (!assistant)
				throw new Error(
					"Live evaluation needs OPENAI_API_KEY or OPEN_AI_API_KEY, plus WB_LLM_MODEL",
				);
			model = assistant.model;
			const result = await runTrial(spec, assistant);
			results[index] = { ...result, round, responses };
			const progress = `[${++completed}/${schedule.length}] ${trial}`;
			console.error(
				`${progress} · ${result.passed ? "pass" : `fail · ${result.failures.join(" · ").slice(0, 220)}`}`,
			);
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(jobs, schedule.length) }, worker),
	);
	const assessment = summarize(results, mode, cases);
	const git = (args: string[]) => {
		const { exitCode, stdout } = Bun.spawnSync(["git", ...args], {
			stderr: "ignore",
		});
		return exitCode === 0 ? stdout.toString().trim() : null;
	};
	console.log(
		JSON.stringify(
			{
				formatVersion: 1,
				mode,
				requestedModel: model,
				responseModels: [
					...new Set(
						results
							.flatMap((trial) =>
								trial.responses.map((response) => response.model),
							)
							.filter(Boolean),
					),
				],
				datasetHash: new Bun.CryptoHasher("sha256")
					.update(JSON.stringify(cases))
					.digest("hex"),
				baseCommit: git(["rev-parse", "HEAD"]),
				worktreeDirty: git(["status", "--porcelain"]) !== "",
				recordedAt: new Date().toISOString(),
				assessment,
				results,
			},
			null,
			2,
		),
	);
	if (
		assessment.eligible
			? !assessment.gatePassed
			: results.some((result) => !result.passed)
	)
		process.exitCode = 1;
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 2;
	}
}
