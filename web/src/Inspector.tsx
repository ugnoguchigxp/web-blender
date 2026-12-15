import {
	Box,
	Check,
	CircleAlert,
	Pencil,
	Ruler,
	SlidersHorizontal,
	SwatchBook,
	Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
	type Change,
	type Checks,
	center,
	rotationPivot,
	rotationPoint,
	type Scene,
	type Vec,
} from "../../shared/schemas/scene";
import { Modeling } from "./Modeling";
import { TextureField, TextureOverview } from "./TexturePanel";

const colors = [
	"#516983",
	"#91a0b5",
	"#dde4eb",
	"#5064e9",
	"#25a99c",
	"#f5a74a",
	"#e9695b",
];
const axes = ["X", "Y", "Z"] as const;
const round = (n: number) => (Math.abs(n) < 0.001 ? n : Number(n.toFixed(3)));
function Field({
	label,
	value,
	onValue,
}: {
	label: string;
	value: number;
	onValue: (n: number) => void;
}) {
	return (
		<input
			type="number"
			id={`field-${label.replaceAll(" ", "-")}`}
			aria-label={label}
			step="any"
			defaultValue={value}
			onFocus={(e) => e.target.select()}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				if (e.key === "Escape") {
					e.currentTarget.value = String(value);
					e.currentTarget.blur();
				}
			}}
			onBlur={(e) => {
				if (e.currentTarget.matches(":disabled")) return;
				const n = e.target.valueAsNumber;
				e.target.value = String(value);
				if (Number.isFinite(n) && n !== value) onValue(n);
			}}
		/>
	);
}
export function Inspector({
	scene,
	edit,
	select,
	busy,
}: {
	scene: Scene;
	edit: (op: Change) => void;
	select: (name: string) => void;
	busy: boolean;
}) {
	const name = scene.selected;
	const part = name && scene.report.parts[name];
	const partId = name ? scene.partIds[name] : undefined;
	const pivot = partId ? (scene.pivots[partId] ?? "center") : "center";
	const [confirm, setConfirm] = useState<string | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	useEffect(() => {
		if (name !== confirm) setConfirm(null);
	}, [confirm, name]);
	const { warnings, contacts, findings, isolated } = scene.report;
	const all = Object.values(scene.report.parts);
	const size = ([0, 1, 2] as const).map((i) =>
		round(
			Math.max(...all.map((p) => p.bbox_max[i])) -
				Math.min(...all.map((p) => p.bbox_min[i])),
		),
	);
	const watertight = all.every((p) => p.watertight);
	const issues = [
		...warnings,
		...findings.map((f) => f.message),
		...isolated.map((n) => `${n} に接触する部品なし`),
	];
	function row(
		label: string,
		values: Vec,
		kind: "position" | "size" | "rotation",
	) {
		return (
			<div className="vrow">
				<div className="sub">
					{label}
					<span>{kind === "rotation" ? "°" : "mm"}</span>
				</div>
				<div className="vector">
					{([0, 1, 2] as const).map((i) => {
						const a = axes[i];
						return (
							<label key={a} htmlFor={`field-${label}-${a}`}>
								<b>{a}</b>
								<Field
									label={`${label} ${a}`}
									value={round(values[i])}
									onValue={(n) => {
										if (!name) return;
										const v: Vec = kind === "size" ? [1, 1, 1] : [0, 0, 0];
										if (kind === "size") {
											v[i] = n / values[i];
											edit({ type: "scale", factors: v, part: name });
										} else if (kind === "position") {
											v[i] = n - values[i];
											edit({ type: "translate", deltaMm: v, part: name });
										} else {
											v[i] = n;
											edit({ type: "rotate", degrees: v, part: name });
										}
									}}
								/>
							</label>
						);
					})}
				</div>
			</div>
		);
	}
	return (
		<aside className="inspector">
			<fieldset disabled={busy}>
				<h2>
					<Box size={15} />
					オブジェクト
				</h2>
				{part && name ? (
					<section key={name}>
						<div className="partTitle">
							<Box size={18} />
							<strong>{name}</strong>
							<button
								type="button"
								className="icon"
								aria-label="部品名を変更"
								onClick={() => setRenaming(renaming === name ? null : name)}
							>
								<Pencil size={14} />
							</button>
							<button
								type="button"
								className="icon"
								aria-label="部品を削除"
								disabled={Object.keys(scene.report.parts).length < 2}
								title={
									Object.keys(scene.report.parts).length < 2
										? "最後の部品は削除できません"
										: "部品を削除"
								}
								onClick={() => setConfirm(name)}
							>
								<Trash2 size={15} />
							</button>
						</div>
						{renaming === name && (
							<form
								className="propertyControl"
								onSubmit={(e) => {
									e.preventDefault();
									const next = String(
										new FormData(e.currentTarget).get("name"),
									);
									if (next !== name)
										edit({ type: "rename", part: partId ?? name, name: next });
									setRenaming(null);
								}}
							>
								<input
									aria-label="新しい部品名"
									name="name"
									pattern="[A-Za-z][A-Za-z0-9_]{0,63}"
									defaultValue={name}
									required
								/>
								<button type="submit">変更</button>
							</form>
						)}
						{confirm === name && (
							<div className="confirm">
								<span>削除しますか？</span>
								<button type="button" onClick={() => setConfirm(null)}>
									戻る
								</button>
								<button
									type="button"
									onClick={() => edit({ type: "remove", part: name })}
								>
									削除
								</button>
							</div>
						)}
						{partId && (
							<TextureField scene={scene} part={name} id={partId} edit={edit} />
						)}
						{row("中心位置", center(part), "position")}
						{row("外形寸法", part.size, "size")}
						<label className="propertyControl sub">
							回転支点
							<select
								value={pivot}
								onChange={(e) =>
									edit({
										type: "pivot",
										part: partId ?? name,
										pivot: rotationPivot.parse(e.target.value),
									})
								}
							>
								<option value="center">外形中心</option>
								<option value="bottom">下端</option>
								<option value="origin">原点</option>
							</select>
						</label>
						<p className="pivotPosition" title="回転支点の座標">
							{rotationPoint(part, pivot).map(round).join(", ")} mm
						</p>
						{row("追加回転", [0, 0, 0], "rotation")}
						<div className="sub colorLabel">
							<SwatchBook size={13} />
							カラー
						</div>
						<div className="colors">
							{colors.map((hex) => (
								<button
									type="button"
									key={hex}
									aria-label={`色 ${hex}`}
									style={{ background: hex }}
									onClick={() => edit({ type: "color", part: name, hex })}
								/>
							))}
							<input
								type="color"
								aria-label="任意の色"
								ref={(input) => {
									if (!input) return;
									// React onChange also observes intermediate picker input. Commit
									// just the native change event when the user accepts the color.
									const commit = () => {
										if (!busy)
											edit({ type: "color", part: name, hex: input.value });
									};
									input.addEventListener("change", commit);
									return () => input.removeEventListener("change", commit);
								}}
							/>
						</div>
						<Modeling scene={scene} busy={busy} edit={edit} />
					</section>
				) : (
					<section className="empty">
						部品を選択すると、位置や寸法を編集できます。
					</section>
				)}
				{!name && <TextureOverview scene={scene} select={select} />}
				{Object.keys(scene.params).length > 0 && (
					<>
						<h2>
							<SlidersHorizontal size={15} />
							シーン全体のパラメータ
						</h2>
						<section className="values">
							{Object.entries(scene.params).map(([k, v]) => (
								<label key={k} htmlFor={`field-${k}`}>
									<span title={k}>{k}</span>
									<Field
										label={k}
										value={v}
										onValue={(n) =>
											edit({ type: "params", values: { [k]: n } })
										}
									/>
								</label>
							))}
						</section>
					</>
				)}
			</fieldset>
			<h2>
				<Ruler size={15} />
				形状検査
			</h2>
			<section className="report">
				{all.length ? (
					<>
						<p className={watertight ? "good" : "warn"}>
							{watertight ? <Check size={14} /> : <CircleAlert size={14} />}
							{watertight ? "全パーツが水密" : "水密でない部品があります"}
						</p>
						<p>
							外形 <span>{size.join(" × ")} mm</span>
						</p>
						<p>
							総体積{" "}
							<span>{round(all.reduce((v, p) => v + p.volume, 0))} mm³</span>
						</p>
						{part && (
							<details>
								<summary>{name} の実測</summary>
								<p>
									体積<span>{round(part.volume)} mm³</span>
								</p>
								<p>
									表面積
									<span>
										{part.surface_area === undefined
											? "未取得"
											: `${round(part.surface_area)} mm²`}
									</span>
								</p>
								<p>
									三角形<span>{part.tris}</span>
								</p>
								<p>
									最小<span>{part.bbox_min.map(round).join(" / ")} mm</span>
								</p>
								<p>
									最大<span>{part.bbox_max.map(round).join(" / ")} mm</span>
								</p>
							</details>
						)}
					</>
				) : (
					<p>部品を追加してください</p>
				)}
				{contacts.map((c) => {
					const a = scene.partIds[c.a],
						b = scene.partIds[c.b];
					const index = scene.constraints.findIndex(
						(check) =>
							check.kind === "contact" &&
							((check.a === a && check.b === b) ||
								(check.a === b && check.b === a)),
					);
					return (
						<div className="contact" key={`${c.a}:${c.b}`}>
							<p>
								{c.a} ↔ {c.b}
								<span>{c.kind === "FlushContact" ? "接触" : c.kind}</span>
							</p>
							{a && b && (c.kind === "FlushContact" || index >= 0) && (
								<label>
									<input
										type="checkbox"
										aria-label={`${c.a} と ${c.b} の接触を保持`}
										checked={index >= 0}
										disabled={
											busy || (index < 0 && scene.constraints.length >= 32)
										}
										onChange={() => {
											const checks: Checks =
												index >= 0
													? scene.constraints.filter((_, i) => i !== index)
													: [...scene.constraints, { kind: "contact", a, b }];
											edit({ type: "constraints", checks });
										}}
									/>
									接触を保持
								</label>
							)}
						</div>
					);
				})}
				{scene.report.checks
					.filter((c) => c.expected.kind !== "contact")
					.map(({ expected, actual }, i) => {
						if (expected.kind === "contact") return null;
						const value = Array.isArray(actual)
							? `${actual.map(round).join(" × ")} mm`
							: typeof actual === "number"
								? expected.kind === "section"
									? `${actual} ループ`
									: expected.kind === "span"
										? `${round(actual)} mm`
										: `${round(actual)}°`
								: "—";
						return (
							<p className="good" key={JSON.stringify([expected, i])}>
								<Check size={14} />
								{expected.part}{" "}
								{expected.kind === "slope"
									? "傾き"
									: expected.kind === "section"
										? "断面"
										: "寸法"}
								<span>{value}</span>
							</p>
						);
					})}
				{!!scene.report.sections?.length && (
					<details>
						<summary>最終形の断面</summary>
						{scene.report.sections.map((section) => (
							<p key={JSON.stringify([section.part, section.zMm])}>
								{section.part} · Z {section.zMm} mm
								<span>
									{section.loops === null
										? "計測不能"
										: `${section.loops} ループ`}
								</span>
							</p>
						))}
					</details>
				)}
				{issues.map((text, i) => (
					<p className="warn" key={text + String(i)}>
						<CircleAlert size={13} />
						{text}
					</p>
				))}
			</section>
		</aside>
	);
}
