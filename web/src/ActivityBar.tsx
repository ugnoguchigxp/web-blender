import {
	Activity,
	ChevronDown,
	CircleAlert,
	CircleCheck,
	Clock3,
	History,
	LoaderCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
	ActivityEntry,
	ActivityFeed,
	Progress,
} from "../../shared/schemas/activity";
import type { Change, Scene } from "../../shared/schemas/scene";
import { pinned } from "./sceneLink";
import { api } from "./useScene";
import "./activity.css";

const actors = {
	assistant: "内蔵 AI",
	external: "外部 AI",
	cli: "CLI",
	web: "Web",
};
const phases = {
	registered: "依頼を受付 ・ 外部 AI の提案待ち",
	reported: "作業報告",
	received: "候補の作成を受付",
	planning: "依頼と条件を整理中",
	designing: "設計案を作成中",
	building: "形状を作成中",
	checking: "出力した形状を検査中",
	printingCheck: "印刷時の置き方と層を検査中",
	printChecked: "印刷用の形状検査を完了",
	measured: "実測完了",
	reviewing: "四面図で外観を確認中",
	retrying: "再試行",
	question: "確認が必要です",
	ready: "候補が完成 ・ 採用待ち",
	invalid: "指定条件が未達です",
	failed: "処理に失敗しました",
	cancelled: "処理を停止しました",
	discarded: "候補を破棄しました",
	saved: "保存しました",
} satisfies Record<Progress["phase"], string>;

const operations: Partial<Record<Change["type"], string>> = {
	createProject: "新しい作品を作成",
	replace: "原稿から形状を計算",
	params: "寸法値を変更",
	add: "部品を追加",
	updateStep: "加工手順を調整",
	color: "色を変更",
	texture: "テクスチャーを更新",
	translate: "部品を移動",
	rotate: "角度を変更",
	scale: "サイズを変更",
	boolean: "部品を合成・切削",
	bevel: "角を丸める",
	batch: "一括加工",
	shell: "中空化",
	openProject: "作品を開く",
	remove: "部品を削除",
};
const inFlight = new Set([
	"received",
	"planning",
	"designing",
	"building",
	"checking",
	"printingCheck",
	"measured",
	"reviewing",
	"retrying",
]);
function label(event: Progress) {
	if (event.phase === "saved") return `r${event.revision} を保存しました`;
	if (event.phase === "reported") return `報告 ・ ${event.detail}`;
	const title =
		(event.operation && operations[event.operation]) || phases[event.phase];
	return [
		title,
		event.detail,
		event.parts !== undefined && `${event.parts} 部品`,
		!!event.checks &&
			(event.phase === "measured"
				? `検査 ${event.checks - (event.failed ?? 0)}/${event.checks} 件合格`
				: `条件 ${event.checks} 件`),
		!!event.outside && `範囲外 ${event.outside} 件`,
	]
		.filter(Boolean)
		.join(" ・ ");
}
function clock(ms: number) {
	return new Date(ms).toLocaleTimeString("ja-JP", {
		hour12: false,
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
}
function tone(event: Progress) {
	if (
		event.failed ||
		event.outside ||
		["failed", "invalid", "question", "retrying"].includes(event.phase)
	)
		return "warning";
	if (["saved", "ready"].includes(event.phase)) return "success";
	return "";
}
function elapsedText(ms: number) {
	const s = Math.max(0, Math.floor(ms / 1000));
	return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

function useActivity(projectId: number, revision: number, version?: number) {
	const [feed, setFeed] = useState<ActivityFeed>();
	const [unavailable, setUnavailable] = useState(false);
	// SSE invalidates this small, project-specific snapshot. A fresh read also
	// restores stages missed during a reload or a disconnected stream.
	useEffect(() => {
		if (version === undefined) return;
		const controller = new AbortController();
		let timer: number | undefined;
		async function load() {
			try {
				const next = await api<ActivityFeed>(
					"activity",
					undefined,
					AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
				);
				if (
					controller.signal.aborted ||
					next.projectId !== projectId ||
					next.revision !== revision
				)
					return;
				setFeed(next);
				setUnavailable(false);
			} catch {
				if (controller.signal.aborted) return;
				setUnavailable(true);
				timer = window.setTimeout(load, 2000);
			}
		}
		void load();
		return () => {
			controller.abort();
			window.clearTimeout(timer);
		};
	}, [projectId, revision, version]);
	return {
		feed:
			feed?.projectId === projectId && feed.revision === revision
				? feed
				: undefined,
		unavailable,
	};
}

function previewUrl(group: ActivityEntry[], running: boolean) {
	const latest = group[0]?.event;
	if (!latest) return;
	if (latest.phase === "saved")
		return pinned(`/api/revisions/${latest.revision}/png`);
	const id = latest.candidateId;
	if (!id) return;
	if (latest.phase === "ready" || latest.phase === "invalid")
		return pinned(`/api/candidates/${id}/files/png`);
	if (running && latest.source === "assistant") {
		const measured = group.find(
			({ event }) => event.phase === "measured" && event.candidateId === id,
		);
		if (measured?.event.attempt)
			return pinned(`/api/candidates/${id}/preview/${measured.event.attempt}`);
	}
}

function recent(scene: Scene, feed?: ActivityFeed) {
	const groups = new Map<string, ActivityEntry[]>();
	for (const entry of feed?.events ?? []) {
		const group = groups.get(entry.run);
		if (group) group.push(entry);
		else groups.set(entry.run, [entry]);
	}
	// Existing installations have saved revisions predating activity tracking.
	if (feed) {
		const saved = new Set(feed.events.map(({ event }) => event.revision));
		for (const record of scene.history) {
			if (
				saved.has(record.revision) ||
				(record.actor !== "cli" && record.actor !== "assistant")
			)
				continue;
			const run = `saved-${record.revision}`;
			groups.set(run, [
				{
					run,
					seq: -record.revision,
					baseRevision: record.revision,
					at: Date.parse(`${record.createdAt.replace(" ", "T")}Z`),
					event: {
						source: record.actor,
						phase: "saved",
						revision: record.revision,
					},
				},
			]);
		}
	}
	return groups;
}

function headline(
	scene: Scene,
	latest: ActivityEntry | undefined,
	running: boolean,
) {
	if (!latest) return "AI の依頼待ち";
	const { event, baseRevision } = latest;
	if (baseRevision !== scene.revision && event.phase !== "saved" && !running)
		return `元の版 r${baseRevision} の作業 ・ 現在は r${scene.revision}`;
	if (inFlight.has(event.phase) && !running)
		return "処理の終了を確認できません";
	const attempt = event.attempt ? `${event.attempt} 回目 ・ ` : "";
	return `${actors[event.source]} ・ ${attempt}${label(event)}`;
}

export function ActivityBar({
	scene,
	version,
	live,
	openCandidate,
}: {
	scene: Scene;
	version?: number;
	live: boolean;
	openCandidate: (id: string) => void;
}) {
	const { feed, unavailable } = useActivity(
		scene.projectId,
		scene.revision,
		version,
	);
	const [expanded, setExpanded] = useState(false);
	const [now, setNow] = useState(Date.now);
	const groups = recent(scene, feed);
	const active = (run: string) =>
		live &&
		!unavailable &&
		!!feed?.active.includes(run) &&
		inFlight.has(groups.get(run)?.[0]?.event.phase ?? "");
	const runs = [...groups.keys()].sort(
		(a, b) => Number(active(b)) - Number(active(a)),
	);
	const first = runs[0];
	const latest = first ? groups.get(first)?.[0] : undefined;
	const running = !!first && active(first);
	const start =
		first &&
		groups
			.get(first)
			?.findLast(({ event }) => event.candidateId === latest?.event.candidateId)
			?.at;
	const stamp = latest?.at;
	useEffect(() => {
		if (!running) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [running]);
	const event = latest?.event;
	const status =
		!live || unavailable
			? "作業状況を再接続中"
			: version === undefined
				? "進捗表示にはサーバーの更新が必要です"
				: !feed
					? "作業履歴を取得中"
					: headline(scene, latest, running);
	const state = event ? tone(event) : "";
	const Icon = running
		? LoaderCircle
		: state === "warning"
			? CircleAlert
			: state === "success"
				? CircleCheck
				: Activity;
	return (
		<div className="workTrace">
			<button
				className="traceBar"
				type="button"
				aria-controls="work-trace-list"
				aria-expanded={expanded}
				aria-label="作業履歴"
				onClick={() => setExpanded(!expanded)}
			>
				<Icon size={15} className={running ? "traceSpin" : state} />
				<span className="traceStatus" aria-live="polite" title={status}>
					{status}
				</span>
				{stamp && (
					<time>
						{running && start ? elapsedText(now - start) : clock(stamp)}
					</time>
				)}
				<span className="traceToggle">
					<History size={13} />
					作業履歴
					<ChevronDown size={13} />
				</span>
			</button>
			<div hidden={!expanded} id="work-trace-list" className="traceList">
				{expanded && (
					<>
						<div className="traceHelp">
							外部 AI の作業は、報告や候補が届いた時点で表示します。
						</div>
						{!runs.length && (
							<p className="traceEmpty">
								この作品の新しい作業記録はまだありません。
							</p>
						)}
						{runs.map((run) => {
							const group = groups.get(run);
							const entry = group?.[0];
							if (!group || !entry) return null;
							const { candidateId, source, phase } = entry.event;
							const preview = previewUrl(group, active(run));
							const subject = group.find(
								(e) => e.event.operation === "createProject",
							)?.event.detail;
							const previewAttempt = group.find(
								(e) => e.event.phase === "measured",
							)?.event.attempt;
							return (
								<div key={run} className="traceGroup">
									<div className="traceHead">
										<b>{actors[source]}</b>
										{subject && (
											<span className="traceSubject" title={subject}>
												{subject}
											</span>
										)}
										<span>
											{entry.seq < 0 ? "保存版" : "元版"} r{entry.baseRevision}
										</span>
										<span>
											{new Date(entry.at).toLocaleDateString("ja-JP")}
										</span>
										{candidateId && phase !== "discarded" && (
											<button
												type="button"
												onClick={() => {
													openCandidate(candidateId);
													setExpanded(false);
												}}
											>
												候補を開く
											</button>
										)}
									</div>
									{preview && (
										<a
											href={preview}
											target="_blank"
											rel="noreferrer"
											className="tracePreview"
											key={preview}
										>
											<img
												src={preview}
												alt="作業履歴の四面図"
												loading="lazy"
												onError={(e) => {
													e.currentTarget.hidden = true;
												}}
											/>
											{active(run) && previewAttempt
												? `${previewAttempt} 回目の四面図`
												: "四面図"}
										</a>
									)}
									<ol>
										{group.map(({ seq, at, event: step }, index) => (
											<li key={seq} className={tone(step)}>
												<time>{clock(at)}</time>
												<span>
													{step.attempt &&
														group[index - 1]?.event.attempt !==
															step.attempt && (
															<small>{step.attempt} 回目</small>
														)}
													{label(step)}
												</span>
											</li>
										))}
									</ol>
								</div>
							);
						})}
						<div className="traceHelp">
							<Clock3 size={12} /> 直近の記録を新しい順に表示
						</div>
					</>
				)}
			</div>
		</div>
	);
}
