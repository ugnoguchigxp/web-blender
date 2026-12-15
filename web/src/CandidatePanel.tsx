import { GitCompareArrows } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type {
	Candidate,
	CandidateSummary,
} from "../../shared/schemas/candidate";
import type { Report, Scene, Vec } from "../../shared/schemas/scene";
import { DraftComparison, PartGuide } from "./DraftComparison";
import { PrintPanel } from "./PrintPanel";
import { CandidatePrint } from "./PrintResults";
import { PrintSettings, readPrint } from "./PrintSettings";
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
	if (expected.kind === "span")
		return [
			`${expected.part} の ${expected.axis.toUpperCase()} 寸法`,
			actual === null ? "未計測" : `${actual} mm`,
			`${expected.mm} mm`,
		];
	if (expected.kind === "contact") {
		return [
			`${expected.a} ↔ ${expected.b}`,
			actual === "FlushContact" ? "接触" : (actual ?? "接触なし"),
			"目標 接触",
		];
	}
	if (expected.kind === "hole" || expected.kind === "tray") {
		const hole = expected.kind === "hole";
		return [
			expected.part +
				(hole ? " の穴径（最小・最大）" : " の底厚・壁厚（4方向）"),
			Array.isArray(actual)
				? `${actual.map(rounded).join(" / ")} mm`
				: "計測不能",
			hole
				? `目標 ${expected.diameterMm} mm`
				: `目標 底 ${expected.bottomMm} mm・壁 ${expected.wallMm} mm`,
		];
	}
	if (expected.kind === "size" || expected.kind === "bottom") {
		const size = Array.isArray(actual)
			? `${actual.map(rounded).join(" × ")} mm`
			: "計測不能";
		return [
			expected.part +
				(expected.kind === "bottom" ? " の下端の基準点" : " の外形寸法"),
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
	jump,
	focused,
	scene,
	version,
	busy,
	preview,
	adopted,
	context,
}: {
	scene: Scene;
	jump?: { id: string };
	focused: boolean;
	version: number | undefined;
	busy: boolean;
	preview: (candidate: Candidate | null) => void;
	adopted: (scene: Scene) => void;
	context: () => { view?: { position: Vec; target: Vec }; image?: string };
}) {
	const [rows, setRows] = useState<CandidateSummary[]>([]);
	const [requestedId, setRequestedId] = useState(jump?.id ?? initialCandidate);
	const [detail, setDetail] = useState<Candidate | null>(null);
	const [overlay, setOverlay] = useState(true);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const [refresh, setRefresh] = useState(0);
	const [model, setModel] = useState<string | null | undefined>(undefined);
	const [prompt, setPrompt] = useState("");
	const [printing, showPrint] = useState<number>();
	const [requestPrint, enablePrint] = useState(false);
	const [target, setTarget] = useState<"saved" | "new" | "draft">("saved");
	const [scopeOverride, setScopeOverride] = useState<{
		part: string | null;
		whole: boolean;
	}>();
	const selectedPart = scene.selected
		? (scene.partIds[scene.selected] ?? null)
		: null;
	const wholeScene =
		scopeOverride?.part === selectedPart ? scopeOverride.whole : !focused;
	const [elapsed, setElapsed] = useState(0);
	const revision = scene.revision;
	const id = requestedId ?? preferredCandidate(rows, revision);
	useEffect(() => {
		if (!jump) return;
		setRequestedId(jump.id);
		setTarget("saved");
		setError("");
	}, [jump]);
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
	const separate = !!item && item.project?.id === item.baseRevision + 1;
	const editable = current && item?.status === "ready" && !!item.hash;
	const fromDraft = target === "draft" && editable;
	function chooseTarget(next: typeof target) {
		// An incoming candidate can change the default selection while typing.
		if (next === "draft") {
			if (!editable) return;
			setRequestedId(item.id);
		}
		setTarget(next);
	}
	const changedPart =
		current && !separate && !item?.parent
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
		!separate &&
		!item?.parent &&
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
		if (
			!prompt.trim() ||
			sending ||
			!model ||
			(target === "draft" && !editable)
		)
			return;
		setSending(true);
		setError("");
		try {
			const selectedId =
				target === "saved" && !wholeScene ? selectedPart : null;
			const result = await api<Candidate>("assistant", {
				id: crypto.randomUUID(),
				baseRevision: scene.revision,
				prompt,
				print: requestPrint ? readPrint(event.currentTarget) : undefined,
				selectedId,
				selectedOnly: !!selectedId && !wholeScene,
				...(target === "saved" ? context() : {}),
				newProject: target === "new",
				parent: fromDraft ? { id: item.id, hash: item.hash } : undefined,
			});
			setRequestedId(result.id);
			setTarget("draft");
			setPrompt("");
			enablePrint(false);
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
		setTarget("saved");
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
			{Object.keys(scene.report.parts).length > 0 && (
				<button type="button" onClick={() => showPrint(revision)}>
					保存版 r{revision} の 3D プリント
				</button>
			)}
			{printing && (
				<PrintPanel revision={printing} close={() => showPrint(undefined)} />
			)}
			{model === null && (
				<section className="empty">
					この画面からの AI 依頼は未設定です。Eumenes・MCP・CLI
					の候補はここで比較できます。
				</section>
			)}
			{model && (
				<section>
					<form onSubmit={ask} className="assistantForm">
						<label className="propertyControl">
							依頼先
							<select
								value={target}
								onChange={(e) => chooseTarget(e.target.value as typeof target)}
							>
								<option value="saved">編集中の作品</option>
								<option value="new">新しい作品</option>
								<option value="draft" disabled={!editable}>
									表示中の案を調整
								</option>
							</select>
						</label>
						<label htmlFor="assistant-prompt">LLM に変更を依頼</label>
						<textarea
							id="assistant-prompt"
							maxLength={4000}
							rows={3}
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							required
						/>
						<label>
							<input
								type="checkbox"
								checked={requestPrint}
								onChange={(e) => enablePrint(e.target.checked)}
							/>{" "}
							3D プリント条件を指定
						</label>
						{requestPrint && <PrintSettings assistant />}
						{target === "saved" && scene.selected && (
							<label className="propertyControl">
								<span>
									{wholeScene ? "対象を自動判定" : `対象 ${scene.selected}`}
								</span>
								<span>
									<input
										type="checkbox"
										checked={wholeScene}
										onChange={(e) =>
											setScopeOverride({
												part: selectedPart,
												whole: e.target.checked,
											})
										}
									/>{" "}
									AI に任せる
								</span>
							</label>
						)}
						<div className="candidateActions">
							<button
								type="submit"
								className="primary"
								disabled={
									busy ||
									sending ||
									!prompt.trim() ||
									(target === "draft" && !editable)
								}
							>
								候補を作る
							</button>
						</div>
						<small>
							依頼・設計情報・確認画像を OpenAI の {model} に送ります。
						</small>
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
								setTarget("saved");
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
					{item.project && (
						<strong>
							{separate ? "新しい作品 ・ " : ""}
							{item.project.title}
						</strong>
					)}
					{item.prompt && <p className="candidatePrompt">{item.prompt}</p>}
					<p role="status">
						{item.question ? "確認が必要です" : labels[item.status]} · 元版 r
						{item.baseRevision}
						{item.status === "running" && ` · ${elapsed} 秒`}
						{item.adoptedRevision ? ` · 採用 r${item.adoptedRevision}` : ""}
					</p>
					{item.error && <p className="warn">{item.error}</p>}
					{item.report?.print && (
						<CandidatePrint
							key={item.id}
							id={item.id}
							report={item.report.print}
						/>
					)}
					{item.question && (
						<>
							<p>{item.question}</p>
							{!item.newProject && (
								<PartGuide base={item.baseRevision} parent={item.parent?.id} />
							)}
						</>
					)}
					{current &&
						model &&
						["failed", "invalid"].includes(item.status) &&
						item.prompt && (
							<button
								type="button"
								onClick={() => {
									setPrompt(
										item.question
											? `${item.prompt}\n質問　${item.question}\n回答　`
											: (item.prompt ?? ""),
									);
									if (item.parent) {
										setRequestedId(item.parent.id);
										setTarget("draft");
									} else setTarget(item.newProject ? "new" : "saved");
									document.getElementById("assistant-prompt")?.focus();
								}}
							>
								{item.question ? "回答を添えて続ける" : "依頼を見直す"}
							</button>
						)}
					{item.attempts && item.attempts > 1 && (
						<small>試行 {item.attempts} 回</small>
					)}
					{item.review && item.review.summary !== item.error ? (
						<p>{item.review.summary}</p>
					) : (
						!item.review &&
						item.report && (
							<small>
								外観の確認記録はありません。四面図をご確認ください。
							</small>
						)
					)}
					{item.hash &&
						(!item.registered || !item.brief?.requirements.length) && (
							<small>今回の依頼に対応する必須の実測条件は未登録です。</small>
						)}
					{!!item.brief?.assumptions.length && (
						<details className="draftNotes">
							<summary>AI が仮に決めたこと</summary>
							{item.brief.assumptions.map((text) => (
								<p key={text}>{text}</p>
							))}
						</details>
					)}
					{item.brief?.changes.map((edit) => (
						<p key={edit.index} className="warn">
							条件変更「{edit.previous.quote}」→「{edit.quote}」
						</p>
					))}
					{item.adoptedRevision && (
						<div className="candidateActions">
							<a
								href={pinned(
									"/?project=" +
										item.project?.id +
										"&revision=" +
										item.adoptedRevision,
								)}
							>
								保存版を開く
							</a>
							<a
								href={pinned(`/api/revisions/${item.adoptedRevision}/glb`)}
								download
							>
								3D ファイル
							</a>
							<a
								href={pinned(`/api/revisions/${item.adoptedRevision}/png`)}
								download
							>
								四面図
							</a>
						</div>
					)}
					{!current && ["ready", "invalid", "failed"].includes(item.status) && (
						<p className="warn">
							現行版は r{scene.revision} です。
							{item.parent || item.requestId
								? "最新の作品を確認して改めて依頼してください。"
								: "採用するには再評価してください。"}
						</p>
					)}
					{item.hash && ["ready", "invalid"].includes(item.status) && (
						<>
							<img
								src={pinned(`/api/candidates/${item.id}/files/png`)}
								alt="候補の四面図"
							/>
							{(item.parent || (!separate && item.brief && item.previous)) && (
								<DraftComparison
									key={item.id}
									id={item.id}
									parent={item.parent?.id}
									base={item.baseRevision}
								/>
							)}
							{item.parent && (
								<button
									type="button"
									onClick={() => {
										setTarget("saved");
										setRequestedId(item.parent?.id);
									}}
								>
									前の案を見る
								</button>
							)}
							{model && editable && (
								<button
									type="button"
									onClick={() => {
										chooseTarget("draft");
										document.getElementById("assistant-prompt")?.focus();
									}}
								>
									この案を調整
								</button>
							)}
							{current && !separate && !item.parent && (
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
					{item.parent && (
						<small>
							保存版からの変更　
							{item.cumulativeDifferences?.map((d) => d.name).join("、") ||
								"なし"}
						</small>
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
							!item.parent &&
							!item.requestId &&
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
