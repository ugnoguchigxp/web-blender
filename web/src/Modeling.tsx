import { useState } from "react";
import type { Change, Scene, Vec } from "../../shared/schemas/scene";

const operations = {
	bevel: "面取り",
	boolean: "ブーリアン",
	shell: "中空化",
	array: "配列",
	mirror: "ミラー",
	extrude: "押し出し",
	inset: "インセット",
	align: "整列",
	translate: "相対移動",
	section: "断面計測",
} as const;
const shapes = { box: "直方体", cyl: "円柱", sphere: "球" } as const;
const axes = { x: "X", y: "Y", z: "Z" } as const;
const faces = {
	top: "上面",
	bottom: "底面",
	front: "正面",
	back: "背面",
	left: "左面",
	right: "右面",
} as const;
const operationLabels: Partial<Record<Change["type"], string>> = {
	...operations,
	rotate: "回転",
	scale: "拡縮",
	color: "材質",
	remove: "削除",
	rename: "改名",
};

function NumberValue({
	name,
	label,
	value,
	min,
	max,
	step = "any",
}: {
	name: string;
	label: string;
	value: number;
	min?: number;
	max?: number;
	step?: number | "any";
}) {
	return (
		<label className="modelField">
			{label}
			<input
				type="number"
				name={name}
				defaultValue={value}
				min={min}
				max={max}
				step={step}
				required
			/>
		</label>
	);
}
function Choice({
	name,
	label,
	options,
}: {
	name: string;
	label: string;
	options: Record<string, string>;
}) {
	return (
		<label className="modelField">
			{label}
			<select name={name} aria-label={label}>
				{Object.entries(options).map(([value, text]) => (
					<option key={value} value={value}>
						{text}
					</option>
				))}
			</select>
		</label>
	);
}

export function PrimitiveForm({
	busy,
	create,
}: {
	busy: boolean;
	create: (change: Change) => void;
}) {
	return (
		<form
			className="modelForm"
			onSubmit={(e) => {
				e.preventDefault();
				const data = new FormData(e.currentTarget);
				const sizeMm: Vec = [
					Number(data.get("width")),
					Number(data.get("depth")),
					Number(data.get("height")),
				];
				const atMm: Vec = [
					Number(data.get("x")),
					Number(data.get("y")),
					Number(data.get("z0")) + sizeMm[2] / 2,
				];
				create({
					type: "add",
					shape: String(data.get("shape")) as keyof typeof shapes,
					name: String(data.get("name")) || undefined,
					sizeMm,
					atMm,
				});
			}}
		>
			<fieldset disabled={busy}>
				<Choice name="shape" label="形状" options={shapes} />
				<label className="modelField">
					部品名
					<input
						name="name"
						pattern="[A-Za-z][A-Za-z0-9_]{0,63}"
						placeholder="自動"
					/>
				</label>
				<div className="modelVector">
					<NumberValue name="width" label="幅 X" value={24} min={0.001} />
					<NumberValue name="depth" label="奥行 Y" value={24} min={0.001} />
					<NumberValue name="height" label="高さ Z" value={24} min={0.001} />
				</div>
				<div className="modelVector">
					<NumberValue name="x" label="中心 X" value={0} />
					<NumberValue name="y" label="中心 Y" value={0} />
					<NumberValue name="z0" label="底面 Z" value={0} />
				</div>
				<button type="submit" className="primary">
					追加する
				</button>
			</fieldset>
		</form>
	);
}

export function Modeling({
	scene,
	busy,
	edit,
}: {
	scene: Scene;
	busy: boolean;
	edit: (op: Change) => void;
}) {
	const [type, setType] = useState<keyof typeof operations>("bevel");
	const part = scene.selected;
	if (!part) return null;
	const tools = Object.fromEntries(
		Object.keys(scene.report.parts)
			.filter((name) => name !== part)
			.map((name) => [name, name]),
	);
	const steps = scene.steps.flatMap((step, index) =>
		"part" in step && step.part === part ? [{ step, index }] : [],
	);
	const editable = steps.filter(
		({ step }) =>
			step.type in operations &&
			step.type !== "boolean" &&
			step.type !== "section",
	);
	return (
		<>
			<details>
				<summary>加工</summary>
				<form
					className="modelForm"
					onSubmit={(e) => {
						e.preventDefault();
						const data = new FormData(e.currentTarget);
						const n = (key: string) => Number(data.get(key));
						const axis = String(data.get("axis")) as keyof typeof axes;
						const face = String(data.get("face")) as keyof typeof faces;
						switch (type) {
							case "bevel":
								edit({
									type,
									part,
									edges: String(data.get("edges")) as
										| "vertical"
										| "all"
										| "top_rim",
									widthMm: n("width"),
									segs: n("segments"),
								});
								break;
							case "boolean":
								edit({
									type,
									part,
									tool: String(data.get("tool")),
									operation: String(data.get("boolean")) as
										| "cut"
										| "add"
										| "intersect",
									keepTool: data.has("keep"),
								});
								break;
							case "shell":
								edit({
									type,
									part,
									wallMm: n("wall"),
									openTop: data.has("open"),
								});
								break;
							case "array":
								edit({
									type,
									part,
									count: n("count"),
									stepMm: [n("x"), n("y"), n("z")],
								});
								break;
							case "mirror":
								edit({ type, part, axis });
								break;
							case "extrude":
								edit({ type, part, face, distanceMm: n("distance") });
								break;
							case "inset":
								edit({
									type,
									part,
									face,
									widthMm: n("width"),
									depthMm: n("depth"),
								});
								break;
							case "align":
								edit({
									type,
									part,
									axis,
									anchor: String(data.get("anchor")) as
										| "min"
										| "center"
										| "max",
									valueMm: n("distance"),
								});
								break;
							case "translate":
								edit({ type, part, deltaMm: [n("x"), n("y"), n("z")] });
								break;
							case "section":
								edit({ type, part, zMm: n("height") });
								break;
						}
					}}
				>
					<fieldset disabled={busy}>
						<label className="modelField">
							加工方法
							<select
								aria-label="加工方法"
								value={type}
								onChange={(e) =>
									setType(e.target.value as keyof typeof operations)
								}
							>
								{Object.entries(operations).map(([key, label]) => (
									<option key={key} value={key}>
										{label}
									</option>
								))}
							</select>
						</label>
						<div key={type} className="modelOptions">
							{type === "bevel" && (
								<>
									<Choice
										name="edges"
										label="稜線"
										options={{
											vertical: "垂直",
											all: "すべて",
											top_rim: "上端",
										}}
									/>
									<NumberValue
										name="width"
										label="幅 mm"
										value={2}
										min={0.001}
									/>
									<NumberValue
										name="segments"
										label="分割数"
										value={4}
										min={1}
										max={32}
										step={1}
									/>
								</>
							)}
							{type === "boolean" && (
								<>
									<Choice
										name="boolean"
										label="演算"
										options={{ cut: "差", add: "和", intersect: "積" }}
									/>
									<Choice name="tool" label="加工に使う部品" options={tools} />
									<label>
										<input type="checkbox" name="keep" /> 工具を残す
									</label>
								</>
							)}
							{type === "shell" && (
								<>
									<NumberValue
										name="wall"
										label="壁厚 mm"
										value={3}
										min={0.001}
									/>
									<label>
										<input type="checkbox" name="open" defaultChecked />{" "}
										上面を開く
									</label>
								</>
							)}
							{type === "array" && (
								<>
									<NumberValue
										name="count"
										label="個数"
										value={2}
										min={2}
										max={64}
										step={1}
									/>
									<div className="modelVector">
										<NumberValue name="x" label="間隔 X" value={20} />
										<NumberValue name="y" label="間隔 Y" value={0} />
										<NumberValue name="z" label="間隔 Z" value={0} />
									</div>
								</>
							)}
							{(type === "mirror" || type === "align") && (
								<Choice name="axis" label="軸" options={axes} />
							)}
							{(type === "extrude" || type === "inset") && (
								<Choice name="face" label="面" options={faces} />
							)}
							{type === "extrude" && (
								<NumberValue name="distance" label="距離 mm" value={2} />
							)}
							{type === "inset" && (
								<>
									<NumberValue
										name="width"
										label="幅 mm"
										value={2}
										min={0.001}
									/>
									<NumberValue name="depth" label="深さ mm" value={0} />
								</>
							)}
							{type === "align" && (
								<>
									<Choice
										name="anchor"
										label="基準"
										options={{ min: "最小", center: "中心", max: "最大" }}
									/>
									<NumberValue name="distance" label="座標 mm" value={0} />
								</>
							)}
							{type === "translate" && (
								<div className="modelVector">
									<NumberValue name="x" label="移動 X" value={0} />
									<NumberValue name="y" label="移動 Y" value={0} />
									<NumberValue name="z" label="移動 Z" value={0} />
								</div>
							)}
							{type === "section" && (
								<NumberValue name="height" label="高さ mm" value={0} />
							)}
						</div>
						<button
							type="submit"
							disabled={type === "boolean" && Object.keys(tools).length === 0}
						>
							適用
						</button>
					</fieldset>
				</form>
			</details>
			{steps.length > 0 && (
				<details>
					<summary>加工履歴</summary>
					<ol className="operationList">
						{steps.map(({ step, index }) => {
							const order = editable.findIndex((row) => row.index === index);
							const previous =
								order >= 0 ? editable[order - 1]?.index : undefined;
							const next = order >= 0 ? editable[order + 1]?.index : undefined;
							const label = operationLabels[step.type] ?? step.type;
							return (
								<li key={index}>
									<span>{label}</span>
									{previous !== undefined && (
										<button
											type="button"
											aria-label={`${label} を前へ`}
											disabled={busy}
											onClick={() =>
												edit({ type: "reorder", from: index, to: previous })
											}
										>
											↑
										</button>
									)}
									{next !== undefined && (
										<button
											type="button"
											aria-label={`${label} を後ろへ`}
											disabled={busy}
											onClick={() =>
												edit({ type: "reorder", from: index, to: next })
											}
										>
											↓
										</button>
									)}
								</li>
							);
						})}
					</ol>
				</details>
			)}
		</>
	);
}
