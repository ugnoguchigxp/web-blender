import { join } from "node:path";
import type {
	PrintOptions,
	PrintPose,
	PrintProgress,
	PrintReport,
} from "../../../shared/schemas/print";
import type { Report } from "../../../shared/schemas/scene";
import { StudioError } from "../scene/document";
import { exportModel } from "../scene/engine";
import type { InspectInput } from "./inspect";

export type PrintTarget = {
	source: string;
	sourceHash: string;
	glb: Uint8Array;
	report: Report;
	partIds: Record<string, string>;
};
export function tolerance(report: Report) {
	return Math.min(
		0.001,
		...report.checks.flatMap(({ expected: e }) =>
			"toleranceMm" in e ? [e.toleranceMm] : [],
		),
	);
}
export type OutputPlan = {
	geometryHash: string;
	units: { partId: string; name: string; pose: PrintPose }[];
};
export type PrintOutput = { "3mf": Uint8Array; stl: Uint8Array }[];
export function checkPrint(
	target: PrintTarget,
	options: PrintOptions,
	runId: string,
	signal?: AbortSignal,
	progress?: (value: PrintProgress) => void,
) {
	return worker<PrintReport>(
		target,
		options,
		runId,
		signal,
		undefined,
		progress,
	);
}
export function prepareOutput(
	target: PrintTarget,
	report: PrintReport,
	units: OutputPlan["units"],
	signal?: AbortSignal,
) {
	return worker<PrintOutput>(target, report.options, report.runId, signal, {
		geometryHash: report.geometryHash,
		units,
	});
}
let active = 0;
async function worker<T extends PrintReport | PrintOutput>(
	target: PrintTarget,
	options: PrintOptions,
	runId: string,
	signal?: AbortSignal,
	output?: OutputPlan,
	progress?: (value: PrintProgress) => void,
) {
	if (active >= 2)
		throw new StudioError("印刷検査中です。完了後に再試行してください", 503);
	active++;
	try {
		const deadline = AbortSignal.timeout(60000);
		const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
		const model = await exportModel(target.source, "3mf", undefined, cancel);
		cancel.throwIfAborted();
		const done = Promise.withResolvers<T>();
		const stop = () =>
			done.reject(
				new StudioError("印刷検査が中断されたか制限時間を超えました"),
			);
		const proc = Bun.spawn(
			[process.execPath, join(import.meta.dir, "worker.ts")],
			{
				env: {},
				stdout: "ignore",
				stderr: "ignore",
				stdin: "ignore",
				ipc(reply: {
					result?: T;
					progress?: PrintProgress;
					error?: string;
					status?: 409 | 422;
				}) {
					if (reply.progress) {
						progress?.(reply.progress);
						return;
					}
					if (reply.result) done.resolve(reply.result);
					else
						done.reject(
							new StudioError(
								reply.error ?? "印刷検査に失敗しました",
								reply.status,
							),
						);
				},
			},
		);
		cancel.addEventListener("abort", stop, { once: true });
		void proc.exited.then(stop);
		try {
			const input: InspectInput = {
				model,
				glb: target.glb,
				sourceHash: target.sourceHash,
				partIds: target.partIds,
				runId,
				options,
				tolerance: tolerance(target.report),
			};
			proc.send({ input, output });
			return await done.promise;
		} finally {
			cancel.removeEventListener("abort", stop);
			if (proc.exitCode === null) proc.kill("SIGKILL");
			await proc.exited;
		}
	} finally {
		active--;
	}
}
