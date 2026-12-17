import { useEffect, useState } from "react";
import type {
	Change,
	Project,
	ProjectVersion,
	Scene,
} from "../../shared/schemas/scene";
import { Dialog } from "./Dialog";
import { PrintPanel } from "./PrintPanel";
import { initialProject, initialRevision, pinned } from "./sceneLink";
import { api } from "./useScene";
import "./projects.css";

const sizes = (p: Pick<Project, "size">) =>
	p.size
		? `${p.size.map((n) => Number(n.toFixed(3))).join(" × ")} mm`
		: "空の作品";
const date = (s: string) =>
	new Date(`${s.replace(" ", "T")}Z`).toLocaleString("ja-JP");
const file = (revision: number, format: string) =>
	pinned(`/api/revisions/${revision}/${format}`);

export function ProjectLibrary({
	scene,
	epoch,
	busy,
	dirty,
	edit,
	close,
	error,
	refresh,
}: {
	scene: Scene;
	epoch?: number;
	busy: boolean;
	dirty: boolean;
	edit: (change: Change, revision: number) => Promise<boolean>;
	close: () => void;
	error: string;
	refresh: () => void;
}) {
	const [results, setItems] = useState<{ key: string; rows: Project[] }>();
	const [selected, select] = useState(initialProject ?? scene.projectId);
	const [history, setHistory] = useState<ProjectVersion[]>([]);
	const [chosen, choose] = useState<number | undefined>(initialRevision);
	const [printing, print] = useState(() => {
		const run = new URLSearchParams(location.search).get("print");
		return initialRevision && run && /^[0-9a-f-]{36}$/i.test(run)
			? { revision: initialRevision, run }
			: undefined;
	});
	const [pending, setPending] = useState(false);
	const [problem, fail] = useState("");
	const [reload, load] = useState(0);
	const [before, page] = useState<number | undefined>(
		initialRevision ? initialRevision + 1 : undefined,
	);
	const key = `${epoch}:${reload}:${scene.revision}`;
	const items = results?.key === key ? results.rows : [];
	const project = items.find((p) => p.id === selected);
	const versions = history.filter((h) => h.projectId === selected);
	const version = versions.find((h) => h.revision === chosen) ?? versions[0];
	const current = scene.projectId === selected;
	const animated =
		version?.revision === scene.revision && scene.engine === "glb@2";
	const locked = busy || pending;
	const active = project?.version;
	useEffect(() => {
		const controller = new AbortController();
		void api<Project[]>("projects", undefined, controller.signal)
			.then((rows) => {
				if (!controller.signal.aborted) setItems({ key, rows });
			})
			.catch(() => {
				if (!controller.signal.aborted) fail("作品を取得できません");
			});
		return () => controller.abort();
	}, [key]);
	useEffect(() => {
		const controller = new AbortController();
		setHistory([]);
		if (!active) return;
		void api<ProjectVersion[]>(
			`projects/${selected}/versions${before ? `?before=${before}` : ""}`,
			undefined,
			controller.signal,
		)
			.then((rows) => {
				if (!controller.signal.aborted) setHistory(rows);
			})
			.catch(() => {
				if (!controller.signal.aborted) fail("履歴を取得できません");
			});
		return () => controller.abort();
	}, [selected, before, active]);
	async function apply(change: Change) {
		if (locked || dirty) return;
		fail("");
		if (await edit(change, scene.revision)) close();
	}
	async function manage(
		action: { type: "rename"; title: string } | { type: "delete" },
	) {
		if (locked || !project) return;
		if (
			action.type === "delete" &&
			!window.confirm(
				`「${project.title}」を一覧から削除しますか？ 保存版は保全されます。`,
			)
		)
			return;
		setPending(true);
		fail("");
		try {
			await api("projects/manage", {
				action,
				id: crypto.randomUUID(),
				projectId: project.id,
				version: project.version,
				baseRevision: scene.revision,
			});
			if (action.type === "delete") {
				select(scene.projectId);
				choose(undefined);
				page(undefined);
			}
			refresh();
		} catch (e) {
			fail(e instanceof Error ? e.message : "作品を更新できません");
		} finally {
			setPending(false);
			load((n) => n + 1);
		}
	}
	if (printing)
		return (
			<PrintPanel
				revision={printing.revision}
				initial={printing.run}
				close={() => print(undefined)}
			/>
		);
	return (
		<Dialog
			title="作品ライブラリ"
			variant="code"
			onClose={close}
			saving={pending}
			error={problem || error}
		>
			<div>
				<strong>作品ライブラリ</strong>
				<div className="fill" />
				<button
					type="button"
					disabled={locked || dirty}
					onClick={() => {
						const title = window.prompt("新しい作品名")?.trim();
						if (title)
							void apply({
								type: "createProject",
								title,
								source: 'units("mm")\n',
							});
					}}
				>
					新規作成
				</button>
				<button type="button" disabled={pending} onClick={close}>
					閉じる
				</button>
			</div>
			{dirty && (
				<div className="warn">
					未保存のスクリプトがあります。編集を続ける前にスクリプト画面で保存または破棄してください。
				</div>
			)}
			{results?.key === key && !project && (
				<p className="warn">
					指定された作品が見つかりません。保存した作品を選んでください。
				</p>
			)}
			<section className="projectShelf">
				<nav aria-label="保存した作品">
					{items.map((p) => (
						<button
							type="button"
							key={p.id}
							aria-pressed={selected === p.id}
							onClick={() => {
								select(p.id);
								page(undefined);
								choose(undefined);
							}}
						>
							<img loading="lazy" alt="" src={file(p.latest, "png")} />
							<span>
								<b>{p.title}</b>
								<small>
									{p.id === scene.projectId ? "編集中 · " : ""}r{p.latest} ·{" "}
									{date(p.updatedAt)}
								</small>
								<small>{sizes(p)}</small>
							</span>
						</button>
					))}
				</nav>
				{project && (
					<section>
						<form
							key={`${project.id}-${project.version}`}
							onSubmit={(e) => {
								e.preventDefault();
								void manage({
									type: "rename",
									title: String(new FormData(e.currentTarget).get("title")),
								});
							}}
						>
							<input
								aria-label="作品名"
								maxLength={120}
								name="title"
								required
								defaultValue={project.title}
							/>
							<button type="submit" disabled={locked}>
								名前を変更
							</button>
							<button
								type="button"
								disabled={locked || current}
								onClick={() => void manage({ type: "delete" })}
							>
								削除
							</button>
						</form>
						{version && (
							<>
								<img
									className="projectPreview"
									alt={`r${version.revision} の四面図`}
									src={file(version.revision, "png")}
								/>
								<select
									aria-label="保存版"
									value={version.revision}
									onChange={(e) => choose(Number(e.target.value))}
								>
									{history.map((v) => (
										<option key={v.revision} value={v.revision}>
											r{v.revision} · {v.title} · {date(v.createdAt)}
										</option>
									))}
								</select>
								<p>{sizes(version)}</p>
								<button
									type="button"
									onClick={() => print({ revision: version.revision, run: "" })}
								>
									3D プリント · 姿勢を検査
								</button>
								<div>
									<a
										href={pinned(
											`/?project=${project.id}&revision=${version.revision}&mode=animation`,
										)}
										target="_blank"
										rel="noopener noreferrer"
									>
										アニメーションで開く
									</a>
									{(animated
										? ["glb", "png"]
										: ["glb", "png", "stl", "3mf", "obj", "step"]
									).map((f) => (
										<a key={f} href={file(version.revision, f)} download>
											{f.toUpperCase()}
										</a>
									))}
								</div>
								<small>
									{animated
										? "ボーンとアニメーションは GLB に含まれます。"
										: "STL は色なし。STEP は形状により平面近似を含みます。"}
								</small>
								{history.length === 50 && (
									<button
										type="button"
										onClick={() => page(history.at(-1)?.revision)}
									>
										以前の版
									</button>
								)}
								{before && (
									<button type="button" onClick={() => page(undefined)}>
										最新の履歴
									</button>
								)}
								{current ? (
									<button
										type="button"
										className="primary"
										disabled={
											dirty || locked || version.revision === scene.revision
										}
										onClick={() => {
											if (
												window.confirm(
													`r${version.revision} を新しい版として復元しますか？`,
												)
											)
												void apply({
													type: "restore",
													revision: version.revision,
												});
										}}
									>
										この版に戻す
									</button>
								) : (
									<button
										type="button"
										className="primary"
										disabled={dirty || locked}
										onClick={() =>
											void apply({
												type: "openProject",
												projectId: project.id,
												revision: project.latest,
											})
										}
									>
										最新版で編集を再開
									</button>
								)}
							</>
						)}
						{before && !version && (
							<button type="button" onClick={() => page(undefined)}>
								これ以上の履歴はありません。最新の履歴に戻る
							</button>
						)}
					</section>
				)}
			</section>
		</Dialog>
	);
}
