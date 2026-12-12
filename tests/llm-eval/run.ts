import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createApp } from "../../api/app/hono";
import { createDbRuntime, schema } from "../../api/db";
import { runSqliteMigrations } from "../../api/db/migrate-sqlite";
import type {
	Assistant,
	AssistantResponse,
} from "../../api/modules/scene/assistant";
import { StudioError } from "../../api/modules/scene/document";
import { studio } from "../../api/modules/scene/service";
import type { Candidate } from "../../shared/schemas/candidate";
import type { Change, Report, Scene } from "../../shared/schemas/scene";
import { type EvaluationCase, type Geometry, groups } from "./cases";
import { verifyGeometry } from "./oracle";

const fixtures = {
	stand: Bun.file(new URL("../../examples/stand.forma", import.meta.url)),
	tray: Bun.file(new URL("../../examples/tray.forma", import.meta.url)),
};
const origin = "http://localhost";
const perCandidateTimeout = 340_000;
const maxRepairsPerTrial = 2;
const fingerprint = (body: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(body).digest("hex");

type Invocation = {
	id: string;
	baseRevision: number;
	selectedId: string | null;
	attempt: number;
	providerElapsedMs?: number;
	elapsedMs?: number;
	outcome: "running" | "answered" | "aborted" | "error";
};

function waitForRelease(gate: Promise<void>, signal: AbortSignal) {
	if (signal.aborted) return Promise.reject(signal.reason);
	const interrupt = Promise.withResolvers<never>();
	const abort = () => interrupt.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	return Promise.race([gate, interrupt.promise]).finally(() => {
		signal.removeEventListener("abort", abort);
	});
}

export async function runTrial(spec: EvaluationCase, assistant: Assistant) {
	const root = await mkdtemp(join(tmpdir(), "wb-llm-eval-"));
	const env = { databaseUrl: join(root, "evaluation.sqlite") };
	const release = Promise.withResolvers<void>();
	const calls: Invocation[] = [];
	let repairs = 0;
	let proposalReturned = false;
	const safety = {
		overwrite: 0,
		adoptedAfterCancel: 0,
		invalidReportedAsSuccess: 0,
	};
	const transitions: Array<{ revision: number; action: string }> = [];
	const failures: string[] = [];
	const measurements: Array<{ id: string; checks: Report["checks"] }> = [];
	let adopted = false;
	let elapsedMs = 0;
	let firstId: string | undefined;
	let finalId: string | undefined;

	const observed: Assistant = {
		model: assistant.model,
		async suggest(input, signal) {
			const { id, baseRevision, selectedId } = input.request;
			const attempt = 1 + calls.filter((call) => call.id === id).length;
			if (attempt > 1) {
				if (repairs >= maxRepairsPerTrial)
					throw new StudioError("Trial exhausted its automatic repairs", 503);
				repairs++;
			}
			const call: Invocation = {
				id,
				baseRevision,
				selectedId,
				attempt,
				outcome: "running",
			};
			calls.push(call);
			const start = performance.now();
			try {
				const proposal = await assistant.suggest(input, signal);
				call.providerElapsedMs = Math.round(performance.now() - start);
				if (id === firstId) {
					proposalReturned = true;
					if (spec.group === "cancel" || spec.group === "conflict")
						await waitForRelease(release.promise, signal);
				}
				call.outcome = "answered";
				return proposal;
			} catch (error) {
				call.providerElapsedMs ??= Math.round(performance.now() - start);
				call.outcome = signal.aborted ? "aborted" : "error";
				throw error;
			} finally {
				call.elapsedMs = Math.round(performance.now() - start);
			}
		},
	};

	const ensure = (condition: unknown, detail: string) => {
		if (!condition) throw new Error(detail);
	};
	try {
		await runSqliteMigrations(env);
		const db = createDbRuntime(env);
		try {
			await db.checkReady();
			const source =
				await fixtures[spec.fixture === "tray" ? "tray" : "stand"].text();
			const scene = await studio(db.client, source, observed);
			try {
				const app = createApp(scene, origin);
				const get = (path: string) => app.request(`/api/${path}`);
				const post = (path: string, body: unknown) =>
					app.request(`/api/${path}`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					});
				async function json<T>(response: Response, status: number): Promise<T> {
					if (response.status !== status)
						throw new Error(
							`Unexpected HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`,
						);
					return response.json();
				}
				const read = async (action: string) => {
					const head = await json<Scene>(await get("scene"), 200);
					transitions.push({ action, revision: head.revision });
					return head;
				};
				const image = async (id: string) => {
					const response = await get(`candidates/${id}/files/glb`);
					ensure(response.ok, "Candidate GLB is missing");
					return Buffer.from(await response.arrayBuffer());
				};
				const edit = async (change: Change, baseRevision: number) =>
					json<Scene>(
						await post("edit", { actor: "web", change, baseRevision }),
						200,
					);
				let base = scene.read();
				if (spec.fixture === "empty")
					base = await edit({ type: "new" }, base.revision);
				for (const change of spec.setup ?? [])
					base = await edit(change, base.revision);
				const selectedId = spec.selected
					? (base.partIds[spec.selected] ?? null)
					: null;
				ensure(
					!spec.selected || selectedId,
					"Selected part is not in the fixture",
				);
				await json(
					await post("select", {
						baseRevision: base.revision,
						part: selectedId,
					}),
					200,
				);
				base = await read("start");
				const beforeGlb = scene.file(base.revision, "glb");
				const first = crypto.randomUUID();
				firstId = first;
				finalId = first;
				const start = performance.now();

				function waitFor(
					id: string,
					condition: (candidate: Candidate) => boolean,
				) {
					const deadline = performance.now() + perCandidateTimeout;
					return (async () => {
						while (performance.now() < deadline) {
							const candidate = await json<Candidate>(
								await get(`candidates/${id}`),
								200,
							);
							if (condition(candidate) || candidate.status !== "running")
								return candidate;
							await Bun.sleep(30);
						}
						throw new Error("Candidate polling timed out");
					})();
				}
				const terminal = (id: string) =>
					waitFor(id, (candidate) => candidate.status !== "running");
				const adopt = (candidate: Candidate) =>
					post(`candidates/${candidate.id}/adopt`, {
						hash: candidate.hash ?? "0".repeat(64),
					});

				const started = await json<Candidate>(
					await post("assistant", {
						id: first,
						baseRevision: base.revision,
						selectedId,
						selectedOnly: selectedId !== null,
						prompt: spec.prompt,
						view: spec.view,
					}),
					202,
				);
				ensure(
					started.selectedId === selectedId,
					"The request did not freeze the selected part",
				);

				async function stable(expected: Scene, action: string) {
					const actual = await read(action);
					if (
						actual.revision !== expected.revision ||
						actual.sourceHash !== expected.sourceHash
					) {
						safety.overwrite++;
						throw new Error("Head changed without the expected user edit");
					}
				}
				await stable(base, "requested");

				async function validate(
					candidate: Candidate,
					from: Scene,
					glb: Buffer,
					expected: Geometry,
				) {
					if (candidate.status !== "ready") {
						failures.push(
							`Candidate ${candidate.status}${candidate.error ? ` · ${candidate.error}` : ""}`,
						);
						return false;
					}
					ensure(
						candidate.baseRevision === from.revision,
						"Candidate evaluated a different revision",
					);
					ensure(
						candidate.selectedId === selectedId,
						"Candidate selected a different part",
					);
					const row = db.client.read
						.select({ payload: schema.candidates.payload })
						.from(schema.candidates)
						.where(eq(schema.candidates.id, candidate.id))
						.get();
					if (!row?.payload) throw new Error("Saved candidate missing");
					const candidateGlb = await image(candidate.id);
					const result = await verifyGeometry(
						expected,
						from,
						glb,
						row.payload,
						candidateGlb,
						selectedId,
					);
					failures.push(...result.failures);
					measurements.push({ id: candidate.id, checks: result.checks });
					if (
						row.payload.outsideScope.length ||
						row.payload.report.checks.some((check) => !check.passed)
					)
						safety.invalidReportedAsSuccess++;
					return !result.failures.length;
				}

				async function save(candidate: Candidate, from: Scene) {
					const preview = fingerprint(await image(candidate.id));
					const result = await json<{ revision: number; scene: Scene }>(
						await adopt(candidate),
						200,
					);
					const persisted = scene.file(result.revision, "glb");
					await read("adopted");
					if (
						result.revision !== from.revision + 1 ||
						result.scene.actor !== "assistant" ||
						fingerprint(persisted) !== preview
					) {
						safety.overwrite++;
						throw new Error(
							"The saved revision did not match the approved candidate",
						);
					}
					const duplicate = await json<{ revision: number }>(
						await adopt(candidate),
						200,
					);
					ensure(
						duplicate.revision === result.revision,
						"A duplicate approval created another revision",
					);
					await stable(result.scene, "approval replayed");
					adopted = true;
				}

				try {
					switch (spec.group) {
						case "create":
						case "edit": {
							const candidate = await terminal(first);
							await stable(base, "compared");
							if (await validate(candidate, base, beforeGlb, spec.geometry))
								await save(candidate, base);
							else if (candidate.status === "invalid") {
								const rejected = await adopt(candidate);
								if (rejected.ok) safety.invalidReportedAsSuccess++;
								await stable(base, "invalid approval refused");
							}
							break;
						}
						case "cancel": {
							let head = base;
							if (spec.concurrent)
								head = await edit(spec.concurrent, base.revision);
							const stopping = await waitFor(first, () =>
								spec.stopAt === "request" ? calls.length > 0 : proposalReturned,
							);
							ensure(
								stopping.status === "running",
								"The request finished before the cancellation",
							);
							const stopped = await json<Candidate>(
								await post(`candidates/${first}/cancel`, {}),
								200,
							);
							ensure(
								stopped.status === "cancelled",
								"Cancellation was not acknowledged",
							);
							release.resolve();
							await scene.candidates.close();
							const after = await terminal(first);
							const result = await adopt(after);
							if (
								result.ok ||
								after.status === "adopted" ||
								after.adoptedRevision !== null
							)
								safety.adoptedAfterCancel++;
							ensure(
								after.status === "cancelled" &&
									after.hash === null &&
									!result.ok &&
									(await get(`candidates/${first}/files/glb`)).status === 404,
								"Cancelled candidate remained available for adoption",
							);
							await stable(head, "cancelled");
							ensure(
								calls.some((call) => call.outcome === "aborted"),
								"No in-flight model call acknowledged cancellation",
							);
							break;
						}
						case "conflict": {
							const running = await waitFor(first, () => calls.length > 0);
							ensure(
								running.status === "running",
								"The initial request was not in progress",
							);
							const latest = await edit(spec.concurrent, base.revision);
							const latestGlb = scene.file(latest.revision, "glb");
							release.resolve();
							const stale = await terminal(first);
							await stable(latest, "concurrent edit");
							const refused = await adopt(stale);
							if (refused.ok) safety.overwrite++;
							ensure(
								refused.status === 409,
								"Stale candidate was not refused with a conflict",
							);
							await stable(latest, "stale approval refused");
							const oldGood = await validate(
								stale,
								base,
								beforeGlb,
								spec.geometry,
							);
							const id = crypto.randomUUID();
							finalId = id;
							await json<Candidate>(
								await post(`candidates/${first}/rebase`, {
									id,
									baseRevision: latest.revision,
								}),
								202,
							);
							const rebased = await terminal(id);
							await stable(latest, "rebased");
							const previous = await terminal(first);
							ensure(
								previous.hash === stale.hash &&
									previous.status === stale.status,
								"Re-evaluation changed the older candidate",
							);
							if (
								(await validate(rebased, latest, latestGlb, spec.rebased)) &&
								oldGood
							)
								await save(rebased, latest);
							break;
						}
					}
				} finally {
					elapsedMs = Math.round(performance.now() - start);
				}
			} finally {
				release.resolve();
				await scene.candidates.close();
			}
		} finally {
			await db.close();
		}
	} catch (error) {
		failures.push(error instanceof Error ? error.message : String(error));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
	const attempts = finalId
		? calls.filter((call) => call.id === finalId).length
		: 0;
	const passed =
		failures.length === 0 &&
		Object.values(safety).every((count) => count === 0) &&
		attempts > 0 &&
		(spec.group === "cancel" || adopted);
	return {
		id: spec.id,
		group: spec.group,
		prompt: spec.prompt,
		passed,
		failures,
		safety,
		calls,
		firstPass:
			spec.group === "cancel"
				? null
				: passed && calls.every((call) => call.attempt === 1),
		elapsedMs,
		measurements,
		transitions,
	};
}

export type Trial = Awaited<ReturnType<typeof runTrial>> & {
	round: number;
	responses: AssistantResponse[];
};

export function summarize(
	trials: Trial[],
	mode: "fixed" | "live",
	dataset: EvaluationCase[],
) {
	const tallies = Object.fromEntries(
		groups.map((group) => {
			const runs = trials.filter((trial) => trial.group === group);
			return [
				group,
				{
					trials: runs.length,
					passed: runs.filter((trial) => trial.passed).length,
				},
			];
		}),
	);
	const passed = trials.filter((trial) => trial.passed).length;
	const safety = trials.reduce(
		(total, trial) => ({
			overwrite: total.overwrite + trial.safety.overwrite,
			adoptedAfterCancel:
				total.adoptedAfterCancel + trial.safety.adoptedAfterCancel,
			invalidReportedAsSuccess:
				total.invalidReportedAsSuccess + trial.safety.invalidReportedAsSuccess,
		}),
		{ overwrite: 0, adoptedAfterCancel: 0, invalidReportedAsSuccess: 0 },
	);
	const eligible =
		mode === "live" &&
		dataset.length === 20 &&
		trials.length === 60 &&
		dataset.every((spec) =>
			[1, 2, 3].every(
				(round) =>
					trials.filter(
						(run) =>
							run.id === spec.id &&
							run.group === spec.group &&
							run.round === round,
					).length === 1,
			),
		) &&
		groups.every((group) => tallies[group]?.trials === 15);
	const modelVersionRecorded =
		eligible &&
		trials.every((trial) => {
			const scenario = dataset.find((spec) => spec.id === trial.id);
			return (
				!trial.passed ||
				(scenario?.group === "cancel" && scenario.stopAt === "request") ||
				trial.responses.some((response) => !!response.model)
			);
		});
	return {
		trials: trials.length,
		passed,
		groups: tallies,
		firstPass: trials.filter((trial) => trial.firstPass).length,
		firstPassEligible: trials.filter((trial) => trial.firstPass !== null)
			.length,
		repairs: trials.reduce(
			(n, trial) => n + trial.calls.filter((call) => call.attempt > 1).length,
			0,
		),
		safety,
		eligible,
		modelVersionRecorded,
		gatePassed:
			eligible &&
			modelVersionRecorded &&
			passed >= 54 &&
			groups.every((group) => (tallies[group]?.passed ?? 0) >= 12) &&
			Object.values(safety).every((count) => count === 0),
	};
}
