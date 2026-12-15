import { type FormEvent, useEffect, useState } from "react";
import type { PrintRun } from "../../shared/schemas/print";
import { Dialog } from "./Dialog";
import { PrintResults } from "./PrintResults";
import { PrintSettings, readPrint } from "./PrintSettings";
import { api } from "./useScene";

const label = {
	running: "検査中",
	queued: "待機中",
	completed: "検査完了",
	cancelled: "取消済み",
	failed: "検査失敗",
};
type Entry = Pick<PrintRun, "status" | "runId"> & { createdAt: number };
function message(error: unknown) {
	return error instanceof Error ? error.message : "検査を読み込めません";
}
export function PrintPanel({
	revision,
	close,
	initial,
}: {
	revision: number;
	close: () => void;
	initial?: string;
}) {
	const [history, list] = useState<Entry[]>([]);
	const [id, open] = useState(initial);
	const [run, update] = useState<PrintRun>();
	const [pending, setPending] = useState(false);
	const [error, fail] = useState("");
	const [epoch, refresh] = useState(0);
	const current = run?.runId === id ? run : undefined;
	const running = current?.status === "running" || current?.status === "queued";
	const reload = () => refresh((n) => n + 1);
	useEffect(() => {
		// Each refresh invalidates any in-flight response for this view.
		const abort = new AbortController();
		const { signal } = abort;
		let timer: number;
		async function read() {
			try {
				const rows = await api<Entry[]>(
					`print-runs?revision=${revision}`,
					undefined,
					signal,
				);
				if (signal.aborted) return;
				list(rows);
				if (!id) {
					open(rows[0]?.runId);
					return;
				}
				const result = await api<PrintRun>(
					`print-runs/${id}`,
					undefined,
					signal,
				);
				if (signal.aborted) return;
				if (result.revision !== revision) throw Error("検査の版が異なります");
				update(result);
				if (result.status === "running" || result.status === "queued")
					timer = window.setTimeout(read, 800);
			} catch (e) {
				if (!signal.aborted) fail(message(e));
			}
		}
		void read();
		return () => {
			abort.abort(`view ${epoch} superseded`);
			window.clearTimeout(timer);
		};
	}, [revision, id, epoch]);
	async function start(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		fail("");
		setPending(true);
		try {
			const print = readPrint(e.currentTarget);
			const { glbHash, projectId } = await api<{
				glbHash: string;
				projectId: number;
			}>(`revisions/${revision}`);
			const next = await api<PrintRun>("print-runs", {
				revision,
				glbHash,
				projectId,
				runId: crypto.randomUUID(),
				print,
			});
			update(next);
			open(next.runId);
			reload();
		} catch (e) {
			fail(message(e));
		} finally {
			setPending(false);
		}
	}
	async function cancel() {
		setPending(true);
		try {
			await api(`print-runs/${id}/cancel`, {});
			reload();
		} catch (e) {
			fail(message(e));
		} finally {
			setPending(false);
		}
	}
	return (
		<Dialog
			variant="printDialog"
			title="3D プリント"
			error={error}
			saving={false}
			onClose={close}
		>
			<div>
				<strong>3D プリント　r{revision}</strong>
				<div className="fill" />
				<button type="button" onClick={close}>
					閉じる
				</button>
			</div>
			<form onSubmit={start}>
				<PrintSettings />
				<div className="printBar">
					<button type="submit" disabled={pending || running}>
						印刷姿勢を検査
					</button>
					<small>保存した作品の向きと寸法は変わりません。</small>
				</div>
			</form>
			<div className="printBar">
				{history.length > 0 && (
					<label>
						検査履歴　
						<select
							value={id ?? ""}
							onChange={(e) => {
								fail("");
								open(e.target.value);
							}}
						>
							{history.map((row) => (
								<option key={row.runId} value={row.runId}>
									{new Date(row.createdAt).toLocaleString("ja-JP")} ·{" "}
									{label[row.status]}
								</option>
							))}
						</select>
					</label>
				)}
				<button
					type="button"
					onClick={() => {
						fail("");
						reload();
					}}
				>
					再取得
				</button>
				{running && (
					<>
						<span role="status">
							積層ごとの断面を検査中…
							{current?.progress &&
								` ${current.progress.completed} / ${current.progress.total} 姿勢`}
						</span>
						<button type="button" disabled={pending} onClick={cancel}>
							検査を取り消す
						</button>
					</>
				)}
			</div>
			{current?.error && (
				<div role="alert" className="warn">
					{current.error}
				</div>
			)}
			{current?.report && (
				<PrintResults
					key={current.runId}
					report={current.report}
					run={current}
					url={`/api/revisions/${revision}/glb`}
				/>
			)}
		</Dialog>
	);
}
