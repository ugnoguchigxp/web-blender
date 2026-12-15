import { useState } from "react";
import {
	type Direction,
	type PrintFile,
	type PrintFinding,
	type PrintReport,
	type PrintRun,
	type PrintSelection,
	preferredPose,
	printVerdict,
} from "../../shared/schemas/print";
import { Dialog } from "./Dialog";
import { PrintPreview } from "./PrintPreview";
import { pinned } from "./sceneLink";
import { api } from "./useScene";
import "./print.css";

const format = (x: number) => Number(x.toFixed(3)).toLocaleString("ja-JP");
const title = {
	clear: "選択した姿勢での指摘なし",
	unknown: "確認が必要",
	failed: "条件未達",
	warning: "注意点あり",
};
function description(f: PrintFinding) {
	return [
		f.layerIndex !== undefined ? `第 ${f.layerIndex + 1} 層` : "",
		f.message,
		f.areaMm2 !== undefined ? `${format(f.areaMm2)} mm²` : "",
		f.distanceMm !== undefined ? `${format(f.distanceMm)} mm` : "",
		f.printPointMm
			? `印刷位置 (${f.printPointMm.map(format).join(", ")}) mm`
			: "",
	]
		.filter(Boolean)
		.join(" · ");
}
function Downloads({
	revision,
	runId,
	selection,
}: {
	revision: number;
	runId: string;
	selection: PrintSelection;
}) {
	const [error, fail] = useState("");
	async function download(url: string, file: PrintFile) {
		fail("");
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(45000) });
			if (!response.ok) throw Error("検査結果を再取得してください");
			const data = await response.arrayBuffer();
			const hash = Array.from(
				new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
				(b) => b.toString(16).padStart(2, "0"),
			).join("");
			if (hash !== file.sha256 || data.byteLength !== file.bytes)
				throw Error("印刷ファイルの内容が一致しません");
			const link = document.createElement("a");
			link.href = URL.createObjectURL(
				new Blob([data], {
					type:
						response.headers.get("content-type") ?? "application/octet-stream",
				}),
			);
			link.download = file.filename;
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
		} catch (e) {
			fail(e instanceof Error ? e.message : "ダウンロードできません");
		}
	}
	return (
		<div className="printDownloads">
			<strong>{selection.poses.join(" / ")}</strong>
			{selection.files.map((file) => (
				<a
					key={file.id}
					download={file.filename}
					onClick={(e) => {
						e.preventDefault();
						void download(e.currentTarget.href, file);
					}}
					href={pinned(
						`/api/revisions/${revision}/print/${runId}/${selection.layoutId}/${file.id}`,
					)}
					title={`SHA-256 ${file.sha256}`}
				>
					{file.id}
				</a>
			))}
			{error && (
				<span className="warn" role="alert">
					{error}
				</span>
			)}
		</div>
	);
}
export function PrintResults({
	report,
	url,
	run,
}: {
	report: PrintReport;
	url: string;
	run?: PrintRun;
}) {
	const [index, pickUnit] = useState(0);
	const [issue, pickIssue] = useState(0);
	const [poses, choose] = useState(() =>
		report.units.map((u) => u.preferred ?? u.poses[0]?.poseId),
	);
	const [local, save] = useState<PrintSelection[]>([]);
	const selections = [
		...local,
		...(run?.selections ?? []).filter(
			(s) => !local.some((known) => known.layoutId === s.layoutId),
		),
	];
	const [busy, wait] = useState(false);
	const [error, fail] = useState("");
	const unit = report.units[index];
	const selectedPoses = report.units.map((u, i) =>
		u.poses.find((p) => p.poseId === poses[i]),
	);
	const pose = selectedPoses[index];
	if (!unit || !pose) return <p>検査できる部品がありません</p>;
	const preferred = preferredPose(unit);
	const findings = [
		...pose.findings,
		...report.findings.filter((f) => f.partId === unit.partId),
	];
	const setting = report.options;
	const profile = setting.profile;
	const needsChoice =
		report.units.length > 1 && setting.unitMode === "undecided";
	const valid =
		!needsChoice &&
		!report.blockers.length &&
		setting.objective === "minimize" &&
		selectedPoses.every((p) => p && !p.excluded && !p.incomplete);
	const match = selections.find((s) => s.poses.every((p, i) => p === poses[i]));
	function change(id: Direction) {
		pickIssue(0);
		choose(poses.map((p, i) => (index === i ? id : p)));
		fail("");
	}
	async function select() {
		if (!run?.hash || !valid || busy) return;
		wait(true);
		fail("");
		try {
			const selected = await api<PrintSelection>(
				`print-runs/${run.runId}/select`,
				{ hash: run.hash, poses },
			);
			save([selected, ...local]);
		} catch (e) {
			fail(e instanceof Error ? e.message : "出力できません");
		} finally {
			wait(false);
		}
	}
	return (
		<section className="printResults">
			<h3>形状検査 · {title[printVerdict(report, selectedPoses)]}</h3>
			<p>
				積層 {profile.layerMm} mm ・ 斜面 {profile.minSlopeDeg}° ・{" "}
				{setting.unitMode === "single" || report.units.length === 1
					? "一体"
					: needsChoice
						? "部品別の仮比較"
						: "部品別"}{" "}
				・ {report.units.length} 部品
			</p>
			{report.blockers.map((reason) => (
				<p key={reason} className="warn">
					{reason}
				</p>
			))}
			{report.attempts?.length && (
				<details>
					<summary>AI の提案と形状検査の比較</summary>
					{report.attempts.map((a) => (
						<p key={a.attempt}>
							案 {a.attempt}　
							{a.geometryHash === report.geometryHash
								? "表示中"
								: a.goalsMet
									? "比較済み"
									: "条件未達"}
							　最大差分{" "}
							{a.peakMm2 === null ? "未確認" : `${format(a.peakMm2)} mm²`}　
							{a.advice}
						</p>
					))}
				</details>
			)}
			<div className="printBar">
				{report.units.map((u, i) => (
					<button
						type="button"
						key={u.partId}
						aria-pressed={i === index}
						onClick={() => {
							pickUnit(i);
							pickIssue(0);
						}}
					>
						{u.name}　{poses[i]}
						{u.preferred ? "" : " ⚠"}
					</button>
				))}
			</div>
			<div className="printCompare">
				<PrintPreview
					url={url}
					part={unit.name}
					pose={pose}
					finding={findings[issue]}
					profile={profile}
				/>
				<div>
					<p>
						{preferred
							? preferred.poseId === "fixed"
								? "指定した角度で検査"
								: `推奨　${preferred.poseId} を上向きに配置`
							: "この範囲では推奨姿勢なし"}
					</p>
					<table>
						<thead>
							<tr>
								<th>上向き</th>
								<th>接地 mm²</th>
								<th>最大差分 mm²</th>
								<th>浮き</th>
							</tr>
						</thead>
						<tbody>
							{unit.poses.map((p) => (
								<tr key={p.poseId}>
									<td>
										<button
											type="button"
											aria-pressed={p === pose}
											onClick={() => change(p.poseId)}
										>
											{p.poseId}
											{p.incomplete
												? " ?"
												: p.excluded
													? " ×"
													: p === preferred
														? " ✓"
														: ""}
										</button>
									</td>
									<td>{format(p.contactAreaMm2)}</td>
									<td>{p.incomplete ? "—" : format(p.peakRiskAreaMm2)}</td>
									<td>{p.incomplete ? "—" : p.floatingRegions}</td>
								</tr>
							))}
						</tbody>
					</table>
					<small>
						✓ 推奨　× 対象外　? 未確認
						<br />
						最大差分は下層から支えられる範囲を超えた面積です。サポート材の量は未計測です。
					</small>
				</div>
			</div>
			<p>
				{unit.name}　{pose.sizeMm.map(format).join(" × ")} mm　初層{" "}
				{format(pose.firstAreaMm2)} mm²　{pose.layers} 層　橋渡し候補{" "}
				{pose.bridgeCount} 件　代表肉厚{" "}
				{unit.sampledWallMm === null
					? "未確認"
					: `${format(unit.sampledWallMm)} mm`}
			</p>
			<div className="printIssues">
				{findings.map((f, i) => (
					<button
						key={`${f.code}-${f.layerIndex}-${f.message}-${f.printPointMm}-${f.areaMm2}`}
						type="button"
						aria-pressed={i === issue}
						onClick={() => pickIssue(i)}
					>
						{description(f)}
					</button>
				))}
			</div>
			{pose.findingCount > pose.findings.length && (
				<small>姿勢の指摘 {pose.findingCount} 件から代表例を表示中</small>
			)}
			<p>未確認　{report.unverified.join("、")}</p>
			<details>
				<summary>検査時の条件と配置</summary>
				<pre>
					{JSON.stringify(
						{
							options: setting,
							rotation: pose.rotation,
							translationMm: pose.translationMm,
							wallPointMm: unit.wallPointMm,
							heightToBase: pose.heightToBase,
							centerOverBase: pose.centerOverBase,
							firstRegions: pose.firstRegions,
							boundaryAreaMm2: pose.boundaryAreaMm2,
							steepAreaMm2: pose.steepAreaMm2,
							glbHash: report.glbHash,
						},
						null,
						2,
					)}
				</pre>
			</details>
			{run && (
				<>
					{needsChoice && (
						<p className="warn">
							出力するには印刷単位を「部品ごとに印刷」にして再検査してください。
						</p>
					)}
					<p>
						各部品を別々に配置します。読み込み後はスライサーで向き、縮尺、初層を確認してください。
					</p>
					{match ? (
						<Downloads
							revision={run.revision}
							runId={run.runId}
							selection={match}
						/>
					) : (
						<button type="button" disabled={!valid || busy} onClick={select}>
							{busy ? "ファイルを照合中…" : "選んだ姿勢で 3MF・STL を作成"}
						</button>
					)}
					{error && (
						<p role="alert" className="warn">
							{error}
						</p>
					)}
					{selections.some((s) => s !== match) && (
						<details>
							<summary>ほかの保存済み配置</summary>
							{selections
								.filter((s) => s !== match)
								.map((s) => (
									<Downloads
										key={s.layoutId}
										revision={run.revision}
										runId={run.runId}
										selection={s}
									/>
								))}
						</details>
					)}
				</>
			)}
		</section>
	);
}
export function CandidatePrint({
	report,
	id,
}: {
	report: PrintReport;
	id: string;
}) {
	const [open, show] = useState(false);
	return (
		<>
			<button type="button" onClick={() => show(true)}>
				印刷姿勢を比較 · {title[report.verdict]}
			</button>
			{open && (
				<Dialog
					variant="printDialog"
					saving={false}
					error=""
					title="候補の印刷姿勢"
					onClose={() => show(false)}
				>
					<div>
						<strong>候補の印刷姿勢</strong>
						<div className="fill" />
						<button type="button" onClick={() => show(false)}>
							閉じる
						</button>
					</div>
					<PrintResults
						report={report}
						url={`/api/candidates/${id}/files/glb`}
					/>
				</Dialog>
			)}
		</>
	);
}
