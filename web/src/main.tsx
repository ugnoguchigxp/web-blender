import {
	Activity,
	AlertCircle,
	Box,
	Boxes,
	Check,
	ChevronDown,
	ChevronRight,
	Clapperboard,
	CodeXml,
	Cylinder,
	Download,
	Eye,
	EyeOff,
	Focus,
	GitCompareArrows,
	Grid3X3,
	History,
	Images,
	Layers3,
	Maximize,
	Menu,
	MousePointer2,
	MousePointerClick,
	Move3d,
	Plus,
	Radio,
	Redo2,
	Rotate3d,
	Scaling,
	SlidersHorizontal,
	Terminal,
	Torus,
	Undo2,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Candidate } from "../../shared/schemas/candidate";
import type { Scene } from "../../shared/schemas/scene";
import { ActivityBar } from "./ActivityBar";
import { AnimationMode } from "./AnimationMode";
import { CandidatePanel } from "./CandidatePanel";
import { Dialog } from "./Dialog";
import { Inspector } from "./Inspector";
import { PrimitiveForm } from "./Modeling";
import {
	initialAnimation,
	initialCandidate,
	initialProject,
	initialRevision,
	pinned,
} from "./sceneLink";
import { api, useScene } from "./useScene";
import { type Mode, type View, viewport } from "./viewport";
import "./main.css";

const modes = [
	["select", "選択", "V", MousePointer2],
	["translate", "移動", "G", Move3d],
	["rotate", "回転", "R", Rotate3d],
	["scale", "拡縮", "S", Scaling],
] as const;
const shapes = [
	["box", "立方体", Box],
	["cyl", "円柱", Cylinder],
	["sphere", "球", Torus],
] as const;
const views: Record<View, string> = {
	iso: "斜め",
	front: "正面",
	right: "右面",
	back: "背面",
	top: "上面",
};
function actor(name: string) {
	if (name === "assistant") return "AI";
	return name === "web" ? "ブラウザ" : name === "cli" ? "CLI" : "Studio";
}

import { ProjectLibrary } from "./ProjectLibrary";

function Studio() {
	const [library, showLibrary] = useState(!!initialProject);
	const [animation, showAnimation] = useState(
		!initialProject && initialAnimation,
	);
	const {
		scene,
		error,
		busy,
		live,
		saving,
		behind,
		select,
		edit,
		setError,
		candidateVersion,
		activityVersion,
		libraryVersion,
		focused,
		refresh,
		accept,
	} = useScene();
	const canvas = useRef<HTMLCanvasElement>(null);
	const view = useRef<ReturnType<typeof viewport> | null>(null);
	const [loaded, setLoaded] = useState(0);
	const [mode, setMode] = useState<Mode>("select");
	const [visibility, setVisibility] = useState<{
		revision: number;
		hidden: string[];
	}>();
	const hidden =
		visibility && visibility.revision === scene?.revision
			? visibility.hidden
			: undefined;
	const [gridPreference, setGrid] = useState<boolean>();
	const imported = scene?.engine === "glb@2";
	const surfaces = !!scene?.textures || imported;
	const grid = gridPreference ?? !surfaces;
	const [wire, setWire] = useState(false);
	const [hiddenTextureRevision, setHiddenTextureRevision] = useState<number>();
	const textured = hiddenTextureRevision !== scene?.revision;
	const [lighting, setLighting] = useState<boolean>();
	const studioLighting = lighting ?? surfaces;
	const [parallel, setParallel] = useState(false);
	const [dimensions, setDimensions] = useState(false);
	const [translucent, setTranslucent] = useState(false);
	const [snap, setSnap] = useState(false);
	const [section, setSection] = useState<number | null>(null);
	const [menu, setMenu] = useState(false);
	const [primitiveOpen, setPrimitiveOpen] = useState(false);
	const [panel, setPanel] = useState(initialCandidate ? "rightOpen" : "");
	const [jump, setJump] = useState<{ id: string }>();
	const [candidatesOpen, setCandidatesOpen] = useState(!!initialCandidate);
	const [candidate, preview] = useState<Candidate | null>(null);
	const [draft, setDraft] = useState<{
		text: string;
		original: string;
		revision: number;
	} | null>(null);
	const [scriptOpen, setScriptOpen] = useState(false);
	const dirty = !!draft && draft.text !== draft.original;
	useEffect(() => {
		if (!dirty) return;
		const warn = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			e.returnValue = true;
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [dirty]);
	const [restore, setRestore] = useState<{
		target: number;
		base: number;
	} | null>(null);
	const [fatal, setFatal] = useState(false);

	const selected = scene?.selected;
	const ready = !!scene && !fatal;
	const pending = !!busy || behind || (!fatal && loaded !== scene?.revision);
	useEffect(() => {
		if (!ready || !canvas.current) return;
		try {
			const mounted = viewport(canvas.current, {
				edit,
				select,
				loaded: setLoaded,
			});
			view.current = mounted;
			return () => {
				mounted.dispose();
				view.current = null;
			};
		} catch (e) {
			setFatal(true);
			setError(`3D を初期化できません。四面図を表示します。${e}`);
		}
	}, [ready, select, edit, setError]);
	useEffect(() => {
		if (ready) view.current?.hide(hidden ?? []);
	}, [hidden, ready]);
	useEffect(() => {
		if (animation || !ready || !scene || !view.current) return;
		const current = view.current;
		current.load(scene).catch((e) => {
			if (current === view.current && current.isCurrent(scene.revision)) {
				setFatal(true);
				setError(`${String(e)}。四面図を表示します。`);
			}
		});
	}, [animation, scene, setError, ready]);
	useEffect(() => {
		if (!ready || !view.current) return;
		let cancelled = false;
		const visible =
			candidate?.baseRevision === scene?.revision ? candidate : null;
		view.current
			.preview(
				visible?.id ?? null,
				visible?.differences
					.filter((part) => part.kind !== "removed")
					.map((part) => part.name) ?? [],
			)
			.catch((e) => {
				if (!cancelled)
					setError(e instanceof Error ? e.message : "候補を表示できません");
			});
		return () => {
			cancelled = true;
		};
	}, [ready, candidate, scene?.revision, setError]);
	useEffect(() => {
		if (!ready) return;
		view.current?.select(selected ?? null);
		view.current?.mode(imported ? "select" : mode);
		view.current?.grid(grid);
		view.current?.wire(wire);
		view.current?.textures(textured);
		view.current?.studioLighting(studioLighting);
		view.current?.enable(!pending && !animation);
		view.current?.suspend(animation);
	}, [
		ready,
		selected,
		mode,
		wire,
		grid,
		pending,
		textured,
		studioLighting,
		animation,
		imported,
	]);
	useEffect(() => {
		if (!ready) return;
		view.current?.projection(parallel);
		view.current?.measure(dimensions);
		view.current?.transparency(translucent);
		view.current?.snap(snap ? 1 : null);
		view.current?.section(section);
	}, [ready, parallel, dimensions, translucent, snap, section]);
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (animation || library || scriptOpen || restore || primitiveOpen)
				return;
			if (e.key === "Escape") {
				view.current?.cancelGesture();
				setMenu(false);
				setPanel("");
				return;
			}
			if (
				e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLTextAreaElement ||
				e.target instanceof HTMLSelectElement ||
				e.ctrlKey ||
				e.metaKey ||
				e.altKey
			)
				return;
			const k = e.key.toUpperCase();
			const item = modes.find((m) => m[2] === k);
			if (item && !imported) setMode(item[0]);
			if (k === "F") view.current?.frame();
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [animation, library, scriptOpen, restore, primitiveOpen, imported]);
	if (!scene)
		return <main className="splash">{error || "シーンに接続中…"}</main>;
	const parts = Object.entries(scene.report.parts);

	const triangles = parts.reduce((count, [, p]) => count + p.tris, 0);
	const url = `/api/revisions/${scene.revision}/`;
	function toggle(next: string) {
		setPanel((prev) => (prev === next ? "" : next));
	}
	function openSource(current: Scene) {
		if (!dirty)
			setDraft({
				text: current.source,
				original: current.source,
				revision: current.revision,
			});
		setScriptOpen(true);
		setError("");
	}
	return (
		<div className={`app ${panel}`}>
			<header>
				<button
					type="button"
					className="mobile"
					aria-label="シーンを開く"
					onClick={() => toggle("leftOpen")}
				>
					<Menu size={18} />
				</button>
				<div className="brand">
					<span>
						<Boxes size={23} />
					</span>
					Forma<span className="word">Studio</span>
				</div>
				<i className="sep" />
				<button
					type="button"
					className="projectTitle"
					aria-label="作品ライブラリ"
					title={scene.project.title}
					onClick={() => showLibrary(true)}
				>
					作品一覧 · {scene.project.title}
				</button>
				<span className="tag" data-testid="revision">
					r{scene.revision}
				</span>
				<div className="fill" />
				<span className={live ? "connect on" : "connect"}>
					<i />
					{live ? "同期中" : "再接続中"}
				</span>
				<button
					type="button"
					className="animationEntry"
					aria-haspopup="dialog"
					onClick={() => {
						setMenu(false);
						showAnimation(true);
					}}
				>
					<Clapperboard size={16} />
					アニメーション
				</button>
				<button
					type="button"
					className="codeBtn"
					disabled={imported && !dirty}
					onClick={() => openSource(scene)}
					aria-label="スクリプト"
				>
					<CodeXml size={16} />
					<span>スクリプト{dirty ? " *" : ""}</span>
				</button>
				<a
					className="primary"
					href={pinned(`${url}glb`)}
					download={`scene-r${scene.revision}.glb`}
				>
					<Download size={15} />
					GLB
				</a>
				<button
					type="button"
					className="codeBtn"
					aria-label="AI と変更候補"
					aria-pressed={candidatesOpen}
					onClick={() => {
						setJump(undefined);
						setCandidatesOpen(!candidatesOpen);
						setPanel(candidatesOpen ? "" : "rightOpen");
					}}
				>
					<GitCompareArrows size={16} />
					<span>AI と変更候補</span>
				</button>
				<button
					type="button"
					className="mobile rightToggle"
					aria-label="プロパティを開く"
					onClick={() => toggle("rightOpen")}
				>
					<SlidersHorizontal size={18} />
				</button>
			</header>
			<main className="work">
				<aside className="left">
					<h2>
						<Layers3 size={15} />
						シーン<span className="count">{parts.length}</span>
					</h2>
					<div className="tree">
						<div className="treeRoot">
							<ChevronDown size={14} />
							<Boxes size={15} />
							オブジェクト
						</div>
						{parts.map(([name, p]) => (
							<div className="treePart" key={name}>
								<button
									type="button"
									aria-pressed={selected === name}
									className="treeItem"
									onClick={() => {
										void select(name, scene.revision);
										setPanel("");
									}}
								>
									<Box size={15} />
									<span>{name}</span>
									<small>{p.tris}</small>
								</button>
								<button
									type="button"
									title={hidden?.includes(name) ? "表示" : "非表示"}
									aria-label={`表示を切り替える ・ ${name}`}
									aria-pressed={!hidden?.includes(name)}
									onClick={() =>
										setVisibility({
											revision: scene.revision,
											hidden: hidden?.includes(name)
												? hidden.filter((n) => n !== name)
												: [...(hidden ?? []), name],
										})
									}
								>
									{hidden?.includes(name) ? (
										<EyeOff size={14} />
									) : (
										<Eye size={14} />
									)}
								</button>
							</div>
						))}
					</div>
					<h2>
						<History size={15} />
						変更履歴
						<div className="fill" />
						<button
							type="button"
							aria-label="元に戻す"
							title="元に戻す"
							disabled={pending || scene.undoRevision === null}
							onClick={() => void edit({ type: "undo" }, scene.revision)}
						>
							<Undo2 size={15} />
						</button>
						<button
							type="button"
							aria-label="やり直す"
							title="やり直す"
							disabled={pending || scene.redoRevision === null}
							onClick={() => void edit({ type: "redo" }, scene.revision)}
						>
							<Redo2 size={15} />
						</button>
					</h2>
					<div className="history">
						{scene.history.map((h, i) => (
							<button
								key={h.revision}
								className="entry"
								type="button"
								title={h.label}
								disabled={i === 0 || pending}
								onClick={() => {
									setError("");
									setRestore({ target: h.revision, base: scene.revision });
								}}
							>
								<span className="entryHead">
									{h.actor === "cli" ? (
										<Terminal size={14} />
									) : (
										<MousePointerClick size={14} />
									)}{" "}
									{actor(h.actor)}
									<small>r{h.revision}</small>
								</span>
								<span className="change">{h.label}</span>
							</button>
						))}
					</div>
				</aside>
				<div className="stage">
					<nav>
						<div className="addWrap">
							<button
								type="button"
								className="add"
								disabled={pending || imported}
								onClick={() => setMenu(!menu)}
							>
								<Plus size={16} />
								追加
								<ChevronDown size={12} />
							</button>
							{menu && (
								<div className="addMenu">
									{shapes.map(([shape, label, Icon]) => (
										<button
											key={shape}
											disabled={pending}
											type="button"
											onClick={() => {
												setMenu(false);
												void edit({ type: "add", shape }, scene.revision);
											}}
										>
											<Icon size={16} />
											{label}
										</button>
									))}
									<button
										type="button"
										onClick={() => {
											setMenu(false);
											setPrimitiveOpen(true);
										}}
									>
										寸法を指定して追加
									</button>
									<button
										type="button"
										disabled={pending}
										onClick={() => {
											setMenu(false);
											if (
												window.confirm(
													"空のシーンを作成しますか？ 現在のシーンは履歴から復元できます。",
												)
											)
												void edit({ type: "new" }, scene.revision);
										}}
									>
										空のシーンを作成
									</button>
								</div>
							)}
						</div>
						<i className="sep" />
						{modes.map(([type, label, k, Icon]) => (
							<button
								type="button"
								key={type}
								className="mode"
								disabled={fatal || (imported && type !== "select")}
								aria-label={label}
								aria-pressed={(imported ? "select" : mode) === type}
								title={`${label} (${k})`}
								onClick={() => {
									setMode(type);
									setMenu(false);
								}}
							>
								<Icon size={17} />
								<span>{label}</span>
							</button>
						))}
						<div className="fill" />
						<button
							type="button"
							className="icon"
							title="グリッド"
							aria-label="グリッド"
							disabled={fatal}
							aria-pressed={grid}
							onClick={() => setGrid(!grid)}
						>
							<Grid3X3 size={16} />
						</button>
						<button
							type="button"
							className="icon"
							title="ワイヤーフレーム"
							aria-label="ワイヤーフレーム"
							disabled={fatal}
							aria-pressed={wire}
							onClick={() => setWire(!wire)}
						>
							<Box size={17} />
						</button>
					</nav>
					<ActivityBar
						scene={scene}
						version={activityVersion}
						live={live}
						openCandidate={(id) => {
							setJump({ id });
							setCandidatesOpen(true);
							setPanel("rightOpen");
						}}
					/>
					<div className="space">
						{fatal ? (
							<img src={pinned(`${url}png`)} alt="シーンの四面図" />
						) : (
							<canvas
								ref={canvas}
								onPointerDown={() => {
									setMenu(false);
									setPanel("");
								}}
								aria-busy={pending}
								data-revision={loaded}
								aria-label="3D ビューポート"
							/>
						)}
						{fatal ? (
							<div className="camera">
								<button
									type="button"
									onClick={() => {
										setLoaded(0);
										setError("");
										setFatal(false);
									}}
								>
									3D を再試行
								</button>
							</div>
						) : (
							<div className="camera">
								{(Object.keys(views) as View[]).map((v) => (
									<button
										type="button"
										key={v}
										onClick={() => view.current?.frame(v)}
									>
										{views[v]}
									</button>
								))}
								<button
									type="button"
									title="全体を表示 (F)"
									aria-label="全体表示"
									onClick={() => view.current?.frame()}
								>
									<Maximize size={14} />
								</button>
							</div>
						)}
						{pending && (
							<span className="waiting">
								<Activity size={14} />
								{busy ? `${actor(busy)} が編集中` : "読み込み中"}
							</span>
						)}
						{!fatal && (
							<div className="footHint">
								ドラッグで視点回転　·　右ドラッグで移動　·　ホイールでズーム
							</div>
						)}
						{!fatal && (scene.textures || (imported && selected)) && (
							<div className="textureTools">
								{scene.textures && (
									<button
										type="button"
										aria-pressed={textured}
										title="テクスチャーの表示を切り替え"
										onClick={() =>
											setHiddenTextureRevision(
												textured ? scene.revision : undefined,
											)
										}
									>
										<Images size={14} />
										テクスチャー
									</button>
								)}
								{selected && (
									<button
										type="button"
										onClick={() => view.current?.framePart()}
									>
										<Focus size={14} />
										部品を拡大
									</button>
								)}
							</div>
						)}
						{!fatal && (
							<details className="viewportOptions">
								<summary>表示とスナップ</summary>
								<label>
									<input
										type="checkbox"
										checked={studioLighting}
										onChange={(e) => setLighting(e.target.checked)}
									/>{" "}
									スタジオ照明
								</label>
								<label>
									<input
										type="checkbox"
										checked={parallel}
										onChange={(e) => setParallel(e.target.checked)}
									/>{" "}
									平行投影
								</label>
								<label>
									<input
										type="checkbox"
										checked={dimensions}
										onChange={(e) => setDimensions(e.target.checked)}
									/>{" "}
									外形寸法
								</label>
								<label>
									<input
										type="checkbox"
										checked={translucent}
										onChange={(e) => setTranslucent(e.target.checked)}
									/>
									透過
								</label>
								<label>
									<input
										type="checkbox"
										checked={snap}
										onChange={(e) => setSnap(e.target.checked)}
									/>{" "}
									1 mm スナップ
								</label>
								<label>
									<input
										type="checkbox"
										checked={section !== null}
										onChange={(e) =>
											setSection(
												e.target.checked
													? selected
														? (scene.report.parts[selected]?.bbox_max[2] ?? 0)
														: 0
													: null,
											)
										}
									/>{" "}
									水平断面
								</label>
								{section !== null && (
									<label>
										高さ Z mm
										<input
											type="number"
											step="any"
											value={section}
											onChange={(e) => {
												if (Number.isFinite(e.target.valueAsNumber))
													setSection(e.target.valueAsNumber);
											}}
										/>
									</label>
								)}
								{dimensions && selected && scene.report.parts[selected] && (
									<output>
										{scene.report.parts[selected].size
											.map((n) => Number(n.toFixed(3)))
											.join(" × ")}{" "}
										mm
									</output>
								)}
							</details>
						)}
						<a
							className="quad"
							target="_blank"
							rel="noreferrer"
							href={pinned(`${url}png`)}
						>
							<Focus size={15} />
							四面図
						</a>
					</div>
				</div>
				{candidatesOpen ? (
					<CandidatePanel
						focused={focused}
						scene={scene}
						version={candidateVersion}
						jump={jump}
						busy={pending}
						preview={preview}
						adopted={accept}
						context={() => view.current?.context() ?? {}}
					/>
				) : imported ? (
					<aside className="inspector">
						<h2>アニメーション付き GLB</h2>
						<div style={{ padding: "14px", lineHeight: 1.8 }}>
							<p>
								この版は表示・再生用です。「アニメーション」で動作や表情を確認できます。
							</p>
							<p>
								形状は Blender で編集できます。Forma
								での編集は履歴から以前の原稿を復元してください。
							</p>
							{selected && (
								<p>
									{selected}
									<br />
									{scene.report.parts[selected]?.size
										.map((v) => v.toFixed(1))
										.join(" × ")}{" "}
									mm
								</p>
							)}
						</div>
					</aside>
				) : (
					<Inspector
						key={scene.revision}
						scene={scene}
						select={(part) => void select(part, scene.revision)}
						busy={pending}
						edit={(op) => void edit(op, scene.revision)}
					/>
				)}
			</main>
			<footer>
				<Radio size={14} />
				<span className="activity">
					{actor(scene.actor)}
					<ChevronRight size={12} /> {scene.label}
				</span>
				<div className="fill" />
				<span>{parts.length} 部品</span>
				<i />
				{triangles.toLocaleString()} tris
				<i />
				mm
				<i />
				Z-up
			</footer>
			{animation && (
				<AnimationMode
					project={scene.project}
					revision={scene.revision}
					close={() => {
						showAnimation(false);
						const url = new URL(location.href);
						if (url.searchParams.get("mode") === "animation") {
							url.searchParams.delete("mode");
							history.replaceState(history.state, "", url);
						}
					}}
				/>
			)}
			{primitiveOpen && (
				<Dialog
					title="寸法を指定して追加"
					variant="restore"
					saving={saving}
					error={error}
					onClose={() => setPrimitiveOpen(false)}
				>
					<div>
						<Box size={16} />
						寸法を指定して追加（mm）
						<div className="fill" />
						<button
							type="button"
							aria-label="閉じる"
							disabled={saving}
							onClick={() => setPrimitiveOpen(false)}
						>
							<X size={17} />
						</button>
					</div>
					<div>
						<PrimitiveForm
							busy={pending}
							create={async (op) => {
								if (await edit(op, scene.revision)) setPrimitiveOpen(false);
							}}
						/>
					</div>
				</Dialog>
			)}
			{scriptOpen && draft && (
				<Dialog
					title="スクリプト"
					variant="code"
					error={error}
					saving={saving}
					onClose={() => setScriptOpen(false)}
				>
					<div>
						<CodeXml size={17} />
						スクリプト<span className="tag">r{draft.revision}</span>
						<div className="fill" />
						<button
							type="button"
							aria-label="閉じる"
							disabled={saving}
							title="閉じる（下書きはこのタブに保持）"
							onClick={() => setScriptOpen(false)}
						>
							<X size={17} />
						</button>
					</div>
					<textarea
						aria-label="Forma-Pipe"
						spellCheck={false}
						readOnly={saving}
						value={draft.text}
						onChange={(e) => setDraft({ ...draft, text: e.target.value })}
					/>
					<div>
						{draft.revision !== scene.revision ? (
							<span className="warn">
								別の版が保存されました。必要な変更をコピーして最新版を読み込んでください。
							</span>
						) : (
							<span>
								{dirty && scene.steps.length
									? "反映すると、加工履歴をこの原稿にまとめます"
									: dirty
										? "未保存の下書き"
										: "Forma-Pipe　/　mm"}
							</span>
						)}
						<div className="fill" />
						{(dirty || draft.revision !== scene.revision) && (
							<button
								type="button"
								disabled={saving}
								onClick={() => {
									if (
										dirty &&
										!window.confirm("下書きを破棄し、最新版を読み込みますか？")
									)
										return;
									setDraft({
										text: scene.source,
										original: scene.source,
										revision: scene.revision,
									});
									setError("");
								}}
							>
								{dirty ? "下書きを破棄" : "最新版を読み込む"}
							</button>
						)}
						<button
							type="button"
							className="primary"
							disabled={pending || draft.revision !== scene.revision}
							onClick={async () => {
								if (
									await edit(
										{ type: "replace", source: draft.text },
										draft.revision,
									)
								) {
									setDraft(null);
									setScriptOpen(false);
								}
							}}
						>
							<Check size={15} />
							検査して反映
						</button>
					</div>
				</Dialog>
			)}
			{library && (
				<ProjectLibrary
					scene={scene}
					epoch={libraryVersion}
					busy={pending || !live}
					dirty={dirty}
					edit={edit}
					close={() => showLibrary(false)}
					error={error}
					refresh={refresh}
				/>
			)}
			{restore !== null && (
				<Dialog
					title="履歴から復元"
					variant="restore"
					saving={saving}
					error={error}
					onClose={() => setRestore(null)}
				>
					<div>r{restore.target} を新しい版として復元</div>
					{restore.base !== scene.revision && (
						<div className="warn" role="alert">
							別の版が保存されました。履歴を確認して選び直してください。
						</div>
					)}
					<img
						alt={`r${restore.target} の四面図`}
						src={pinned(`/api/revisions/${restore.target}/png`)}
					/>
					<div>
						<button
							type="button"
							disabled={saving}
							onClick={() => setRestore(null)}
						>
							キャンセル
						</button>
						<div className="fill" />
						<button
							type="button"
							disabled={pending || restore.base !== scene.revision}
							className="primary"
							onClick={async () => {
								if (
									await edit(
										{ type: "restore", revision: restore.target },
										restore.base,
									)
								)
									setRestore(null);
							}}
						>
							復元する
						</button>
					</div>
				</Dialog>
			)}
			{error && !scriptOpen && !restore && !primitiveOpen && (
				<div role="alert" className="error">
					<AlertCircle size={17} />
					<span>{error}</span>
					<button
						type="button"
						aria-label="エラーを閉じる"
						onClick={() => setError("")}
					>
						<X size={16} />
					</button>
				</div>
			)}
		</div>
	);
}
// A saved preview stays on the requested revision even if the shared editor
// changes projects. Avoid loading the active model or subscribing to edits.
function RevisionAnimation({ revision }: { revision: number }) {
	const [title, setTitle] = useState<string>();
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		void api<Pick<Scene, "revision" | "projectId" | "projectTitle">>(
			`revisions/${revision}`,
			undefined,
			controller.signal,
		)
			.then((saved) => {
				if (saved.projectId !== initialProject || saved.revision !== revision)
					throw Error("指定された作品と保存版が一致しません。");
				setTitle(saved.projectTitle);
			})
			.catch((e) => {
				if (!controller.signal.aborted) setError(String(e));
			});
		return () => controller.abort();
	}, [revision]);
	const back = () => {
		const url = new URL(location.href);
		url.searchParams.delete("mode");
		location.replace(url);
	};
	if (!title || !initialProject)
		return (
			<main className="splash">
				{error || "保存版を読み込み中…"}
				{error && (
					<button type="button" onClick={back}>
						作品一覧に戻る
					</button>
				)}
			</main>
		);
	return (
		<AnimationMode
			project={{ id: initialProject, title }}
			revision={revision}
			backLabel="作品一覧に戻る"
			close={back}
		/>
	);
}

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		initialAnimation && initialRevision ? (
			<RevisionAnimation revision={initialRevision} />
		) : (
			<Studio />
		),
	);
