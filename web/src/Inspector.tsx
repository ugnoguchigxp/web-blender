import {
	Box,
	Check,
	CircleAlert,
	Ruler,
	SlidersHorizontal,
	SwatchBook,
	Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
	type Change,
	center,
	type Scene,
	type Vec,
} from "../../shared/schemas/scene";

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
	busy,
}: {
	scene: Scene;
	edit: (op: Change) => void;
	busy: boolean;
}) {
	const name = scene.selected;
	const part = name && scene.report.parts[name];
	const [confirm, setConfirm] = useState<string | null>(null);
	useEffect(() => {
		if (name !== confirm) setConfirm(null);
	}, [confirm, name]);
	const { warnings, contacts, findings, isolated } = scene.report;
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
						{row("中心位置", center(part), "position")}
						{row("外形寸法", part.size, "size")}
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
					</section>
				) : (
					<section className="empty">
						部品を選択すると、位置や寸法を編集できます。
					</section>
				)}
				{Object.keys(scene.params).length > 0 && (
					<>
						<h2>
							<SlidersHorizontal size={15} />
							パラメータ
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
				<p className="good">
					<Check size={14} />
					全パーツが水密
				</p>
				{contacts.map((c) => (
					<p key={`${c.a}:${c.b}`}>
						{c.a} ↔ {c.b}
						<span>{c.kind === "FlushContact" ? "接触" : c.kind}</span>
					</p>
				))}
				{scene.report.checks
					.filter((c) => c.expected.kind !== "contact")
					.map(({ expected, actual }, i) => {
						if (expected.kind === "contact") return null;
						const value = Array.isArray(actual)
							? `${actual.map(round).join(" × ")} mm`
							: typeof actual === "number"
								? `${round(actual)}°`
								: "—";
						return (
							<p className="good" key={JSON.stringify([expected, i])}>
								<Check size={14} />
								{expected.part} {expected.kind === "slope" ? "傾き" : "寸法"}
								<span>{value}</span>
							</p>
						);
					})}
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
