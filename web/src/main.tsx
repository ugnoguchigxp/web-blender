import {
	Activity,
	AlertCircle,
	Box,
	Boxes,
	Check,
	ChevronDown,
	ChevronRight,
	CodeXml,
	Cylinder,
	Download,
	Focus,
	Grid3X3,
	History,
	Layers3,
	Maximize,
	Menu,
	MousePointer2,
	MousePointerClick,
	Move3d,
	Plus,
	Radio,
	Rotate3d,
	Scaling,
	SlidersHorizontal,
	Terminal,
	Torus,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Scene } from "../../shared/schemas/scene";
import { Dialog } from "./Dialog";
import { Inspector } from "./Inspector";
import { useScene } from "./useScene";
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
	top: "上面",
};
function actor(name: string) {
	return name === "web" ? "ブラウザ" : name === "cli" ? "CLI" : "Studio";
}
function Studio() {
	const { scene, error, busy, live, saving, behind, select, edit, setError } =
		useScene();
	const canvas = useRef<HTMLCanvasElement>(null);
	const view = useRef<ReturnType<typeof viewport> | null>(null);
	const [loaded, setLoaded] = useState(0);
	const [mode, setMode] = useState<Mode>("select");
	const [grid, setGrid] = useState(true);
	const [wire, setWire] = useState(false);
	const [menu, setMenu] = useState(false);
	const [panel, setPanel] = useState("");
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
		if (!ready || !scene || !view.current) return;
		const current = view.current;
		current.load(scene).catch((e) => {
			if (current === view.current && current.isCurrent(scene.revision)) {
				setFatal(true);
				setError(`${String(e)}。四面図を表示します。`);
			}
		});
	}, [scene, setError, ready]);
	useEffect(() => {
		if (!ready) return;
		view.current?.select(selected ?? null);
		view.current?.mode(mode);
		view.current?.grid(grid);
		view.current?.wire(wire);
		view.current?.enable(!pending);
	}, [ready, selected, mode, wire, grid, pending]);
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (scriptOpen || restore) return;
			if (e.key === "Escape") {
				view.current?.cancelGesture();
				setMenu(false);
				setPanel("");
				return;
			}
			if (
				e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLTextAreaElement ||
				e.ctrlKey ||
				e.metaKey ||
				e.altKey
			)
				return;
			const k = e.key.toUpperCase();
			const item = modes.find((m) => m[2] === k);
			if (item) setMode(item[0]);
			if (k === "F") view.current?.frame();
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [scriptOpen, restore]);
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
				<span className="sceneTitle">Scene 01</span>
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
					className="codeBtn"
					onClick={() => openSource(scene)}
					aria-label="スクリプト"
				>
					<CodeXml size={16} />
					<span>スクリプト{dirty ? " *" : ""}</span>
				</button>
				<a
					className="primary"
					href={`${url}glb`}
					download={`scene-r${scene.revision}.glb`}
				>
					<Download size={15} />
					GLB
				</a>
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
							<button
								type="button"
								key={name}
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
						))}
					</div>
					<h2>
						<History size={15} />
						変更履歴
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
								disabled={pending}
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
								</div>
							)}
						</div>
						<i className="sep" />
						{modes.map(([type, label, k, Icon]) => (
							<button
								type="button"
								key={type}
								className="mode"
								disabled={fatal}
								aria-label={label}
								aria-pressed={mode === type}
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
					<div className="space">
						{fatal ? (
							<img src={`${url}png`} alt="シーンの四面図" />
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
						<a
							className="quad"
							target="_blank"
							rel="noreferrer"
							href={`${url}png`}
						>
							<Focus size={15} />
							四面図
						</a>
					</div>
				</div>
				<Inspector
					key={scene.revision}
					scene={scene}
					busy={pending}
					edit={(op) => void edit(op, scene.revision)}
				/>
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
							<span>{dirty ? "未保存の下書き" : "Forma-Pipe　/　mm"}</span>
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
						src={`/api/revisions/${restore.target}/png`}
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
			{error && !scriptOpen && !restore && (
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
const root = document.getElementById("root");
if (root) createRoot(root).render(<Studio />);
