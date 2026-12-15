import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GeometryChange } from "../../../shared/schemas/scene";
import { StudioError } from "./document";
import type { SectionRequest } from "./measurements";

export type EngineJob = {
	source: string;
	steps: GeometryChange[];
	requested: SectionRequest[];
	allowEmpty: boolean;
	glb: string;
	png: string;
	exportFile?: { path: string; format: "obj" | "3mf" | "stl" | "step" };
};
export const diagnosticLimit = 4 * 1024 * 1024;

function child(directory: string) {
	let reply: ReturnType<typeof Promise.withResolvers<string>> | undefined;
	const proc = Bun.spawn(
		[process.execPath, join(import.meta.dir, "engine-worker.ts")],
		{
			cwd: directory,
			env: {},
			stdin: "ignore",
			stdout: "ignore",
			stderr: "ignore",
			ipc(message) {
				if (
					typeof message === "string" &&
					Buffer.byteLength(message) <= diagnosticLimit
				)
					reply?.resolve(message);
				else reply?.reject(new StudioError("エンジンからの応答が不正です"));
			},
		},
	);
	const interrupted = () => new StudioError("エンジンの処理が中断されました");
	void proc.exited.then(() => reply?.reject(interrupted()));
	return {
		uses: 0,
		async run(job: EngineJob, signal?: AbortSignal) {
			const deadline = AbortSignal.timeout(30000);
			const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
			active.throwIfAborted();
			const wait = Promise.withResolvers<string>();
			reply = wait;
			const interrupt = () => wait.reject(interrupted());
			active.addEventListener("abort", interrupt, { once: true });
			try {
				proc.send(job);
				return await wait.promise;
			} finally {
				active.removeEventListener("abort", interrupt);
				reply = undefined;
			}
		},
		async close() {
			if (proc.exitCode === null) proc.kill("SIGKILL");
			await proc.exited;
		},
		get alive() {
			return proc.exitCode === null && proc.signalCode === null;
		},
	};
}

// Each evaluation owns its child until the result arrives. Keep at most one
// idle WASM instance, never a modeling session. A timeout destroys that process.
export function createEngineProcesses() {
	const dir = mkdtempSync(join(tmpdir(), "wb-engine-"));
	type Child = ReturnType<typeof child>;
	const all = new Set<Child>();
	let idle: Child | undefined;
	let closed = false;
	return {
		async run(job: EngineJob, signal?: AbortSignal) {
			if (closed) throw new StudioError("エンジンは停止しました");
			if (idle && !idle.alive) {
				all.delete(idle);
				idle = undefined;
			}
			const proc = idle ?? child(dir);
			idle = undefined;
			all.add(proc);
			try {
				const result = await proc.run(job, signal);
				if (!closed && !idle && ++proc.uses < 64) idle = proc;
				return result;
			} finally {
				if (idle !== proc) {
					await proc.close();
					all.delete(proc);
				}
			}
		},
		async close() {
			closed = true;
			idle = undefined;
			await Promise.all(Array.from(all, (p) => p.close()));
			all.clear();
			await rm(dir, { recursive: true, force: true });
		},
	};
}
export type EngineProcesses = ReturnType<typeof createEngineProcesses>;
