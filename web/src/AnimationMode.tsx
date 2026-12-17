import {
	ArrowLeft,
	ChevronDown,
	ChevronUp,
	Clapperboard,
	Eye,
	FileBox,
	FolderOpen,
	Pause,
	Play,
	Repeat,
	RotateCcw,
	Scan,
	SkipBack,
	SlidersHorizontal,
	Smile,
	StepBack,
	StepForward,
	X,
} from "lucide-react";
import { useLayoutEffect, useReducer, useRef, useState } from "react";
import type { Project } from "../../shared/schemas/scene";
import type { Control } from "./animation/controls";
import type { Playback } from "./animation/playback";
import { Preview, type Saved } from "./animation/preview";
import { type View, views } from "./animation/stage";
import { VoicePreview } from "./animation/VoicePreview";
import "./animation.css";

type Actions = {
	player: Playback;
	update: (action: (player: Playback) => void) => void;
};

function Transport({ player, update }: Actions) {
	const { time, playing, duration, fps, loop, speed } = player;
	if (player.manual)
		return (
			<div className="motionReturn">
				<span>手動で確認中</span>
				<button
					type="button"
					className="codeBtn"
					onClick={() => update((p) => p.setManual(false))}
				>
					<RotateCcw size={15} /> {time.toFixed(2)} 秒のクリップに戻る
				</button>
			</div>
		);
	return (
		<div className="motionTransport">
			<input
				type="range"
				aria-label="再生位置（秒）"
				min={0}
				max={duration}
				step="any"
				value={time}
				onChange={(e) => update((p) => p.seek(e.target.valueAsNumber))}
			/>
			<div className="motionRow">
				<div className="motionButtons">
					<button
						type="button"
						aria-label="先頭に戻る"
						title="先頭に戻る"
						onClick={() => update((p) => p.seek(0))}
					>
						<SkipBack size={16} />
					</button>
					<button
						type="button"
						aria-label="1コマ戻る"
						title="1コマ戻る（←）"
						onClick={() => update((p) => p.seek(time - 1 / fps))}
					>
						<StepBack size={17} />
					</button>
					<button
						type="button"
						className="primary"
						aria-label={playing ? "一時停止" : "再生"}
						title="再生・一時停止（スペース）"
						onClick={() => update((p) => p.toggle())}
					>
						{playing ? (
							<Pause size={17} fill="currentColor" />
						) : (
							<Play size={17} fill="currentColor" />
						)}
						{playing ? "一時停止" : "再生"}
					</button>
					<button
						type="button"
						aria-label="1コマ進む"
						title="1コマ進む（→）"
						onClick={() => update((p) => p.seek(time + 1 / fps))}
					>
						<StepForward size={17} />
					</button>
					<button
						type="button"
						aria-label="ループ"
						aria-pressed={loop}
						title="ループ"
						onClick={() =>
							update((p) => {
								p.loop = !loop;
							})
						}
					>
						<Repeat size={16} />
					</button>
				</div>
				<span className="motionTime">
					<b>{time.toFixed(2)}</b> / {duration.toFixed(2)} 秒
				</span>
				<div className="motionRates">
					<select
						aria-label="コマ送りの間隔"
						value={fps}
						onChange={(e) =>
							update((p) => {
								p.fps = Number(e.target.value);
							})
						}
					>
						{[24, 30, 60].map((v) => (
							<option key={v} value={v}>
								{v} fps
							</option>
						))}
					</select>
					<select
						aria-label="再生速度"
						value={speed}
						onChange={(e) =>
							update((p) => {
								p.speed = Number(e.target.value);
							})
						}
					>
						{[0.25, 0.5, 1, 2].map((v) => (
							<option key={v} value={v}>
								{v}×
							</option>
						))}
					</select>
				</div>
			</div>
		</div>
	);
}

function Parameter({
	control,
	override,
	manual,
	change,
}: {
	control: Control;
	override?: number;
	manual: boolean;
	change: (n: number) => void;
}) {
	const [draft, edit] = useState<string>();
	const [min, max] = control.range;
	const value = Number((override ?? control.read()).toFixed(4));
	const measure = control.measure?.(value);
	return (
		<div className="motionParam">
			<div className="motionRow">
				<strong>{control.label}</strong>
				{measure && <span className="motionMeasure">{measure}</span>}
				{manual ? (
					<input
						type="number"
						min={min}
						max={max}
						step="any"
						aria-label={`${control.label}の値`}
						value={draft ?? value}
						onChange={(e) => {
							edit(e.target.value);
							if (
								e.target.validity.valid &&
								Number.isFinite(e.target.valueAsNumber)
							)
								change(e.target.valueAsNumber);
						}}
						onBlur={() => edit(undefined)}
						onKeyDown={(e) => {
							if (e.key === "Enter") e.currentTarget.blur();
						}}
					/>
				) : (
					<span className="motionValue">{value}</span>
				)}
			</div>
			<input
				aria-label={control.label}
				type="range"
				min={min}
				max={max}
				step="any"
				disabled={!manual}
				value={value}
				onChange={(e) => change(e.currentTarget.valueAsNumber)}
			/>
			<div className="motionRow motionScale">
				<span>{min}</span>
				<span>基準 {control.default}</span>
				<span>{max}</span>
			</div>
		</div>
	);
}

function MotionLevel({
	label,
	value,
	set,
	seconds = false,
}: {
	label: string;
	value: number;
	set: (v: number) => void;
	seconds?: boolean;
}) {
	const display = seconds
		? `${value.toFixed(2)} 秒`
		: `${Math.round(value * 100)}%`;
	return (
		<label>
			<span className="motionRow">
				{label}
				<span className="fill" />
				<span className="motionMeasure">{display}</span>
			</span>
			<input
				aria-label={label}
				aria-valuetext={display}
				type="range"
				min="0"
				max={seconds ? 1 : 100}
				step={seconds ? 0.05 : 1}
				value={seconds ? value : Math.round(value * 100)}
				onChange={(e) =>
					set(e.currentTarget.valueAsNumber / (seconds ? 1 : 100))
				}
			/>
		</label>
	);
}

function ExpressionPicker({ player, update }: Actions) {
	const current = player.motion;
	const strengthLabel =
		current && current === player.idle ? "待機の揺れ" : "表情の強さ";
	return (
		<div className="expressionPicker">
			<div className="motionRow motionCaption">
				<Smile size={16} />
				モーション
				<span className="fill" />
				{current && <strong>{current.label}</strong>}
			</div>
			<fieldset className="expressionGrid" aria-label="モーション一覧">
				{player.motions.map((m) => (
					<button
						type="button"
						key={m.clip}
						aria-pressed={current === m}
						onClick={() => update((p) => p.trigger(m.index))}
					>
						{m.label}
					</button>
				))}
			</fieldset>
			{player.idle && (
				<div className="motionRow idleChoice">
					<label>
						<input
							type="checkbox"
							checked={player.autoIdle}
							onChange={(e) =>
								update((p) => p.setIdle(e.currentTarget.checked, false))
							}
						/>
						自動で待機
					</label>
					<span className="fill" />
					<button
						type="button"
						onClick={() =>
							update((p) =>
								p.setIdle(!p.autoIdle || p.motion !== p.idle || !p.playing),
							)
						}
					>
						{player.autoIdle && current === player.idle && player.playing
							? "静止"
							: "待機に戻る"}
					</button>
				</div>
			)}
			{current && (
				<div className="motionLevels">
					<MotionLevel
						label={strengthLabel}
						value={player.intensity}
						set={(v) => update((p) => p.setIntensity(v))}
					/>
					{player.hasGesture && (
						<MotionLevel
							label="身振りの大きさ"
							value={player.gesture}
							set={(v) => update((p) => p.setGesture(v))}
						/>
					)}
					<MotionLevel
						label="移行時間"
						seconds
						value={player.transitionSeconds}
						set={(v) => update((p) => p.setTransitionSeconds(v))}
					/>
				</div>
			)}
		</div>
	);
}

function Parameters({
	player,
	update,
	refresh,
}: Actions & { refresh: () => void }) {
	const { clips, index, manual, controls, profile } = player;
	const hasClip = !!clips.length;
	const speaking = player.motions.find(
		(m) => m.group === "motion" && m.key === "speaking",
	);
	return (
		<div className="motionParams">
			{!!player.motions.length && !manual && (
				<ExpressionPicker player={player} update={update} />
			)}
			{!manual && player.controls.some((c) => c.id === "ParamMouthOpenY") && (
				<VoicePreview
					key={player.gltf.scene.uuid}
					player={player}
					refresh={refresh}
					preview={
						speaking
							? () => update((p) => p.trigger(speaking.index))
							: undefined
					}
				/>
			)}
			{hasClip && (
				<label className="motionClip">
					再生クリップ
					<select
						disabled={manual}
						value={index}
						onChange={(e) => update((p) => p.select(Number(e.target.value)))}
					>
						{clips.map((c, i) => (
							<option key={c.uuid} value={i}>
								{player.motions.find((m) => m.index === i)?.label ||
									c.name ||
									`クリップ ${i + 1}`}{" "}
								· {c.duration.toFixed(2)} 秒
							</option>
						))}
					</select>
				</label>
			)}
			{controls.length ? (
				<>
					{hasClip ? (
						<div className="motionTabs">
							<button
								type="button"
								aria-pressed={!manual}
								onClick={() => update((p) => p.setManual(false))}
							>
								クリップ
							</button>
							<button
								type="button"
								aria-pressed={manual}
								onClick={() => update((p) => p.setManual(true))}
							>
								手動
							</button>
						</div>
					) : (
						<p>再生できるクリップはありません。手動で動きを試せます。</p>
					)}
					<div className="motionRow motionCaption">
						<SlidersHorizontal size={14} />
						{profile ? "操作項目" : "シェイプキー"}
						<span className="fill" />
						{manual ? (
							<button
								type="button"
								onClick={() => update((p) => p.resetPose())}
							>
								<RotateCcw size={13} />
								試す前に戻す
							</button>
						) : (
							"現在の値"
						)}
					</div>
					{controls.map((control) => (
						<Parameter
							key={control.id}
							control={control}
							override={
								control.id === "ParamMouthOpenY" && !manual
									? player.speech?.aperture
									: undefined
							}
							manual={manual}
							change={(n) =>
								update((p) => {
									if (p.manual) control.write(n);
								})
							}
						/>
					))}
					{profile && (
						<details className="motionIds">
							<summary>入力 ID と操作対象</summary>
							{profile.inputs.map((input) => (
								<p key={input.id}>
									{input.id} ·{" "}
									{input.targets.map((t) => t.name ?? `#${t.node}`).join(" / ")}
								</p>
							))}
						</details>
					)}
				</>
			) : (
				hasClip && (
					<p>
						手動で動かせる項目がありません。骨を操作するには対応表を読み込んでください。
					</p>
				)
			)}
		</div>
	);
}

export function AnimationMode({
	project,
	revision,
	backLabel = "モデリングに戻る",
	close,
}: {
	project: Pick<Project, "id" | "title">;
	revision: number;
	backLabel?: string;
	close: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const profileInput = useRef<HTMLInputElement>(null);
	const preview = useRef<Preview | null>(null);
	const saved: Saved = { projectId: project.id, name: project.title, revision };
	const initial = useRef(saved);
	const [, refresh] = useReducer((n) => n + 1, 0);
	const [failed, setFailed] = useState(false);
	const [collapsed, collapse] = useState(false);
	const [dragging, drag] = useState(false);
	useLayoutEffect(() => {
		const modal = dialog.current,
			surface = canvas.current;
		if (!modal || !surface) return;
		modal.showModal();
		surface.focus({ preventScroll: true });
		try {
			const session = new Preview(surface, refresh);
			preview.current = session;
			void session.open(initial.current, undefined, true);
		} catch {
			setFailed(true);
		}
		function pause() {
			if (document.hidden)
				preview.current?.update((p) => {
					p.playing = false;
				});
		}
		document.addEventListener("visibilitychange", pause);
		return () => {
			document.removeEventListener("visibilitychange", pause);
			preview.current?.dispose();
			preview.current = null;
			modal.close();
		};
	}, []);

	const session = preview.current;
	const asset = session?.asset;
	const player = asset?.player;
	const update = (fn: (player: Playback) => void) => session?.update(fn);
	const loading = session?.loading;
	const changed =
		saved.projectId !== asset?.saved?.projectId ||
		saved.revision !== asset?.saved?.revision;
	const still = player && !player.duration && !player.controls.length;
	const status = failed
		? "3D 表示を初期化できません。WebGL の設定を確認してください。"
		: session?.error;
	function open(files: FileList | null) {
		if (!files?.length) return;
		collapse(false);
		session?.files(Array.from(files));
	}
	return (
		<dialog
			ref={dialog}
			className="motion"
			aria-label="アニメーション"
			onCancel={(e) => {
				e.preventDefault();
				close();
			}}
			onKeyDown={(e) => {
				if (e.target !== canvas.current && e.target !== dialog.current) return;
				if (e.metaKey || e.ctrlKey || e.altKey || player?.manual) return;
				if (e.key === " ") update((p) => p.toggle());
				else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
					update((p) =>
						p.seek(p.time + (e.key === "ArrowLeft" ? -1 : 1) / p.fps),
					);
				else return;
				e.preventDefault();
			}}
			onDragOver={(e) => {
				e.preventDefault();
				drag(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null))
					drag(false);
			}}
			onDrop={(e) => {
				e.preventDefault();
				drag(false);
				open(e.dataTransfer.files);
			}}
		>
			<div className="motionHead">
				<button
					type="button"
					className="codeBtn"
					title={`${backLabel}（Esc）`}
					onClick={close}
				>
					<ArrowLeft size={16} />
					{backLabel}
				</button>
				<i className="sep" />
				<strong>
					<Clapperboard size={18} />
					アニメーション
				</strong>
				<span className="motionTitle">{project.title}</span>
				<span className="fill" />
				<span className="motionBadge">
					<Eye size={14} />
					確認のみ
				</span>
				<button
					type="button"
					className="motionCollapse"
					aria-expanded={!collapsed}
					aria-label="操作パネル"
					onClick={() => collapse(!collapsed)}
				>
					{collapsed ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
				</button>
			</div>
			<div className={`motionBody${collapsed ? " collapsed" : ""}`}>
				<div className="motionViewer">
					<div className="motionSpace">
						<canvas
							ref={canvas}
							tabIndex={0}
							aria-label="アニメーションのプレビュー"
							aria-busy={!!loading}
							onPointerDown={(e) =>
								e.currentTarget.focus({ preventScroll: true })
							}
						/>
						{asset && (
							<div className="motionCamera">
								{(Object.keys(views) as View[])
									.filter((v) => v === "full" || player?.profile?.focus)
									.map((v) => (
										<button
											type="button"
											key={v}
											onClick={() => session?.stage.frame(v)}
										>
											{v === "full" && <Scan size={14} />}
											{views[v]}
										</button>
									))}
							</div>
						)}
						<div className="motionNotice" role="status">
							{loading ? (
								<span>{loading} を読み込み中…</span>
							) : (
								asset && (
									<span>
										{player?.motion?.label ??
											asset.variant ??
											(asset.saved
												? `保存版 r${asset.saved.revision}`
												: asset.name)}{" "}
										·{" "}
										{still
											? "静止モデル"
											: player?.manual
												? "手動"
												: player?.playing
													? "再生中"
													: "停止中"}
									</span>
								)
							)}
						</div>
						{status && (
							<div role="alert" className="motionError">
								{status}
								{session && (
									<button
										type="button"
										aria-label="エラーを閉じる"
										onClick={() => {
											session.error = "";
											refresh();
										}}
									>
										<X size={14} />
									</button>
								)}
							</div>
						)}
					</div>
					{player && player.duration > 0 && (
						<fieldset disabled={!!loading}>
							<Transport player={player} update={update} />
						</fieldset>
					)}
				</div>
				<div className="motionPanel">
					<div className="motionSource">
						<div className="motionRow motionCaption">
							<FileBox size={16} />
							確認するモデル
						</div>
						{asset && (
							<div className="motionName">
								<span className="tag">
									{asset.saved
										? asset.variant
											? `r${asset.saved.revision} 用の見本`
											: `保存版 r${asset.saved.revision}`
										: "手元の GLB"}
								</span>
								<strong>{asset.name}</strong>
							</div>
						)}
						{session?.availableExample && asset?.saved ? (
							<button
								type="button"
								className="primary"
								disabled={!!loading}
								onClick={() =>
									asset.saved && void session.open(asset.saved, undefined, true)
								}
							>
								<Clapperboard size={16} />
								{session.availableExample}を開く
							</button>
						) : (
							still && (
								<p>
									この GLB
									には再生できる動きや表情がありません。アニメーションを含む GLB
									を開いてください。
								</p>
							)
						)}
						<input
							ref={fileInput}
							hidden
							multiple
							type="file"
							accept=".glb,.json"
							aria-label="GLB と対応表を選択"
							onChange={(e) => {
								open(e.target.files);
								e.target.value = "";
							}}
						/>
						<button
							type="button"
							className={
								session?.availableExample || player?.duration
									? "codeBtn"
									: "primary"
							}
							disabled={failed}
							onClick={() => fileInput.current?.click()}
						>
							<FolderOpen size={16} />
							手元の GLB を開く
						</button>
						{!player || still ? (
							<p>
								ここに GLB をドロップしても開けます。対応表の JSON
								も一緒に選べます。ファイルはこのタブでのみ読み込みます。
							</p>
						) : null}
						{(changed || asset?.variant) && session && !loading && (
							<button
								type="button"
								className="codeBtn"
								onClick={() => void session.open(saved)}
							>
								<RotateCcw size={14} />
								{asset?.saved && changed ? "最新版" : "保存版"} r{revision}{" "}
								を開く
							</button>
						)}
					</div>
					{asset && (
						<fieldset disabled={!!loading} key={asset.hash}>
							{!still && session && (
								<Parameters
									player={asset.player}
									update={update}
									refresh={session.stage.refresh}
								/>
							)}
							<div className="motionMapping">
								{asset.mapping && <p>{asset.mapping}を適用中</p>}
								<input
									ref={profileInput}
									hidden
									type="file"
									accept=".json"
									aria-label="対応表の JSON を選択"
									onChange={(e) => {
										open(e.target.files);
										e.target.value = "";
									}}
								/>
								<button
									type="button"
									onClick={() => profileInput.current?.click()}
								>
									{asset.mapping ? "対応表を変更" : "対応表を読み込む"}
								</button>
							</div>
						</fieldset>
					)}
				</div>
			</div>
			{dragging && <div className="motionDrop">GLB または対応表をドロップ</div>}
		</dialog>
	);
}
