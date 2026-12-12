import { GitCompareArrows } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type {
	Candidate,
	CandidateSummary,
} from "../../shared/schemas/candidate";
import type { Report, Scene, Vec } from "../../shared/schemas/scene";
import { initialCandidate, pinned } from "./sceneLink";
import { api } from "./useScene";

const labels = {
	running: "評価中",
	ready: "比較できます",
	invalid: "条件未達",
	failed: "評価失敗",
	cancelled: "取消済み",
	discarded: "破棄済み",
	adopted: "採用済み",
};

const rounded = (value: number) => Number(value.toFixed(3));
function preferredCandidate(rows: CandidateSummary[], revision: number) {
	const active = rows.filter((row) =>
		["ready", "invalid", "running"].includes(row.status),
	);
	return (active.find((row) => row.baseRevision === revision) ?? active[0])?.id;
}

function checkDescription({ expected, actual }: Report["checks"][number]) {
	if (expected.kind === "contact") {
		return [
			`${expected.a} ↔ ${expected.b}`,
			actual === "FlushContact" ? "接触" : (actual ?? "接触なし"),
			"目標 接触",
		];
	}
	if (expected.kind === "size") {
		const size = Array.isArray(actual)
			? `${actual.map(rounded).join(" × ")} mm`
			: "計測不能";
		return [
			`${expected.part} の外形寸法`,
			size,
			`目標 ${expected.mm.join(" × ")} mm`,
		];
	}
	if (expected.kind === "slope") {
		const measured =
			typeof actual === "number" ? `${rounded(actual)}°` : "計測不能";
		const delta =
			typeof actual === "number"
				? `（差 ${rounded(actual - expected.degrees)}°）`
				: "";
		return [
			`${expected.part} の傾き`,
			measured,
			`目標 ${expected.degrees}°${delta}`,
		];
	}
	return [
		`${expected.part} の断面`,
		actual === null ? "計測不能" : `${actual} ループ`,
		`目標 ${expected.loops} ループ`,
	];
}

export function CandidatePanel({
	scene,
	version,
	busy,
	preview,
	adopted,
	context,
}: {
	scene: Scene;
	version: number | undefined;
	busy: boolean;
	preview: (candidate: Candidate | null) => void;
	adopted: (scene: Scene) => void;
	context: () => { view?: { position: Vec; target: Vec }; image?: string };
}) {
	const [rows, setRows] = useState<CandidateSummary[]>([]);
	const [requestedId, setRequestedId] = useState(initialCandidate);
	const [detail, setDetail] = useState<Candidate | null>(null);
	const [overlay, setOverlay] = useState(true);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const [refresh, setRefresh] = useState(0);
	const [model, setModel] = useState<string | null | undefined>(undefined);
	const [prompt, setPrompt] = useState("");
	const [wholeScene, setWholeScene] = useState(false);
	const [elapsed, setElapsed] = useState(0);
	const revision = scene.revision;
	const id = requestedId ?? preferredCandidate(rows, revision);
	useEffect(() => {
		const controller = new AbortController();
		void api<{ model: string | null }>(
			"assistant",
			undefined,
			controller.signal,
		)
			.then((result) => {
				if (!controller.signal.aborted) setModel(result.model);
			})
			.catch((e) => {
				if (!controller.signal.aborted)
					setError(e instanceof Error ? e.message : "LLM の設定を読めません");
			});
		return () => controller.abort();
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: SSE and local actions invalidate the candidate list.
	useEffect(() => {
		const controller = new AbortController();
		async function load() {
			try {
				const next = await api<CandidateSummary[]>(
					"candidates",
					undefined,
					controller.signal,
				);
				if (controller.signal.aborted) return;
				setRows(next);
				const choice = requestedId ?? preferredCandidate(next, revision);
				const nextDetail = choice
					? await api<Candidate>(
							`candidates/${choice}`,
							undefined,
							controller.signal,
						)
					: null;
				if (!controller.signal.aborted) setDetail(nextDetail);
			} catch (e) {
				if (!controller.signal.aborted)
					setError(e instanceof Error ? e.message : String(e));
			}
		}
		void load();
		return () => controller.abort();
	}, [requestedId, revision, version, refresh]);

	const item = detail?.id === id ? detail : null;
	const started = item?.status === "running" ? item.createdAt : null;
	useEffect(() => {
		if (!started) return;
		const begin = Date.parse(`${started.replace(" ", "T")}Z`);
		const update = () =>
			setElapsed(Math.max(0, Math.floor((Date.now() - begin) / 1000)));
		update();
		const tick = window.setInterval(update, 1000);
		return () => window.clearInterval(tick);
	}, [started]);
	const current = item?.baseRevision === scene.revision;
	const changedPart = current
		? item?.differences.find(
				(diff) =>
					diff.id === item.selectedId &&
					(diff.fields.includes("position") || diff.fields.includes("shape")),
			)
		: undefined;
	const priorBottom = changedPart
		? scene.report.parts[changedPart.previousName ?? changedPart.name]
				?.bottomCenter
		: undefined;
	const proposedBottom = changedPart
		? item?.report?.parts[changedPart.name]?.bottomCenter
		: undefined;
	const compared =
		overlay &&
		current &&
		item?.hash &&
		["ready", "invalid"].includes(item.status)
			? item
			: null;
	useEffect(() => {
		preview(compared);
		return () => preview(null);
	}, [compared, preview]);

	async function ask(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!prompt.trim() || sending || !model) return;
		setSending(true);
		setError("");
		try {
			const selectedId = scene.selected
				? (scene.partIds[scene.selected] ?? null)
				: null;
			const result = await api<Candidate>("assistant", {
				id: crypto.randomUUID(),
				baseRevision: scene.revision,
				prompt,
				selectedId,
				selectedOnly: !!selectedId && !wholeScene,
				...context(),
			});
			setRequestedId(result.id);
			setPrompt("");
		} catch (e) {
			setError(e instanceof Error ? e.message : "依頼を送信できません");
		} finally {
			setRefresh((n) => n + 1);
			setSending(false);
		}
	}

	async function action(
		name: "adopt" | "cancel" | "discard" | "rebase",
		selected: Candidate,
	) {
		setSending(true);
		setError("");
		setRequestedId(selected.id);
		try {
			if (name === "adopt") {
				const result = await api<{ revision: number; scene: Scene }>(
					`candidates/${selected.id}/adopt`,
					{ hash: selected.hash },
				);
				adopted(result.scene);
			} else {
				const next = await api<Candidate>(
					`candidates/${selected.id}/${name}`,
					name === "rebase"
						? { id: crypto.randomUUID(), baseRevision: scene.revision }
						: {},
				);
				setRequestedId(next.id);
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setRefresh((n) => n + 1);
			setSending(false);
		}
	}

	return (
		<aside className="inspector candidatePanel">
			<h2>
				<GitCompareArrows size={15} /> AI と変更候補
			</h2>
			{model === null && (
				<section className="empty">
					この画面からの AI 依頼は未設定です。Eumenes・MCP・CLI
					の候補はここで比較できます。
				</section>
			)}
			{model && (
				<section>
					<form onSubmit={ask} className="assistantForm">
						<label htmlFor="assistant-prompt">LLM に変更を依頼</label>
						<textarea
							id="assistant-prompt"
							maxLength={4000}
							rows={3}
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							required
						/>
						{scene.selected && (
							<label className="propertyControl">
								<span>
									{wholeScene ? "シーン全体" : `対象 ${scene.selected}`}
								</span>
								<span>
									<input
										type="checkbox"
										checked={wholeScene}
										onChange={(e) => setWholeScene(e.target.checked)}
									/>{" "}
									全体を許可
								</span>
							</label>
						)}
						<div className="candidateActions">
							<button
								type="submit"
								className="primary"
								disabled={busy || sending || !prompt.trim()}
							>
								候補を作る
							</button>
						</div>
						<small>依頼・原稿・表示画像を OpenAI の {model} に送ります。</small>
					</form>
				</section>
			)}
			{rows.length === 0 && (
				<section className="empty">候補はまだありません。</section>
			)}
			{rows.length > 0 && (
				<section>
					<label className="propertyControl">
						候補
						<select
							value={id ?? ""}
							onChange={(e) => {
								setRequestedId(e.target.value || undefined);
								setError("");
							}}
						>
							<option value="">現行版の候補を優先</option>
							{rows.map((row) => (
								<option key={row.id} value={row.id}>
									{row.label ?? labels[row.status]} · r{row.baseRevision} ·{" "}
									{row.id.slice(0, 6)}
								</option>
							))}
						</select>
					</label>
				</section>
			)}
			{error && (
				<section className="warn" role="alert">
					{error}
				</section>
			)}
			{item && (
				<section className="candidateDetail">
					{item.prompt && <p className="candidatePrompt">{item.prompt}</p>}
					<p role="status">
						{labels[item.status]} · 元版 r{item.baseRevision}
						{item.status === "running" && ` · ${elapsed} 秒`}
						{item.adoptedRevision ? ` · 採用 r${item.adoptedRevision}` : ""}
					</p>
					{item.error && <p className="warn">{item.error}</p>}
					{!current && ["ready", "invalid", "failed"].includes(item.status) && (
						<p className="warn">
							現行版は r{scene.revision} です。採用するには再評価してください。
						</p>
					)}
					{item.hash && ["ready", "invalid"].includes(item.status) && (
						<>
							<img
								src={pinned(`/api/candidates/${item.id}/files/png`)}
								alt="候補の四面図"
							/>
							{current && (
								<label className="propertyControl">
									候補を緑の輪郭で重ねる
									<input
										type="checkbox"
										checked={overlay}
										onChange={(e) => setOverlay(e.target.checked)}
									/>
								</label>
							)}
						</>
					)}
					{item.differences.map((diff) => (
						<div className="candidateDifference" key={diff.id}>
							<strong>
								{diff.previousName
									? `${diff.previousName} → ${diff.name}`
									: diff.name}
							</strong>
							<span>
								{diff.kind === "added"
									? "追加"
									: diff.kind === "removed"
										? "削除"
										: diff.fields
												.map(
													(field) =>
														({
															name: "名前",
															position: "位置",
															shape: "形状",
															material: "材質",
															pivot: "回転支点",
														})[field],
												)
												.join("・")}
							</span>
							{(diff.beforeSizeMm || diff.afterSizeMm) && (
								<small>
									{diff.beforeSizeMm
										?.map((n) => Number(n.toFixed(2)))
										.join(" × ") ?? "—"}{" "}
									→{" "}
									{diff.afterSizeMm
										?.map((n) => Number(n.toFixed(2)))
										.join(" × ") ?? "—"}{" "}
									mm
								</small>
							)}
						</div>
					))}
					{item.outsideScope.length > 0 && (
						<p className="warn">
							対象外 {item.outsideScope.map((diff) => diff.name).join("、")}
						</p>
					)}
					{priorBottom && proposedBottom && (
						<p>
							{changedPart?.name} の下端の基準点
							<br />
							{priorBottom.map(rounded).join(", ")} →{" "}
							{proposedBottom.map(rounded).join(", ")} mm
						</p>
					)}
					{item.report?.checks.map((check, i) => {
						const [subject, actual, target] = checkDescription(check);
						return (
							<p
								key={JSON.stringify([check.expected, i])}
								className={check.passed ? "good" : "warn"}
							>
								{subject} · {check.passed ? "合格" : "未達"}
								<br />
								実測 {actual} · {target}
							</p>
						);
					})}
					<div className="candidateActions">
						{item.status === "running" && (
							<button
								type="button"
								disabled={sending}
								onClick={() => void action("cancel", item)}
							>
								停止
							</button>
						)}
						{["ready", "invalid", "failed"].includes(item.status) && (
							<button
								type="button"
								disabled={sending}
								onClick={() => void action("discard", item)}
							>
								破棄
							</button>
						)}
						{!current &&
							["ready", "invalid", "failed"].includes(item.status) && (
								<button
									type="button"
									disabled={sending || busy}
									onClick={() => void action("rebase", item)}
								>
									最新版で再評価
								</button>
							)}
						{["ready", "invalid"].includes(item.status) && (
							<button
								type="button"
								className="primary"
								disabled={
									sending ||
									busy ||
									!current ||
									!item.hash ||
									item.status !== "ready"
								}
								onClick={() => void action("adopt", item)}
							>
								採用
							</button>
						)}
					</div>
				</section>
			)}
		</aside>
	);
}
