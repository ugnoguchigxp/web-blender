import { Euler, MathUtils, Quaternion } from "three";
import { type PrintOptions, printOptions } from "../../shared/schemas/print";

const fields = [
	["layerMm", "積層ピッチ", 0.2],
	["minSlopeDeg", "下向き斜面の下限 (°)", 45],
	["firstLayerMm", "初層の厚さ"],
	["lineWidthMm", "線幅", 0.45],
	["nozzleMm", "ノズル径", 0.4],
	["bridgeMm", "橋渡しの上限"],
	["minWallMm", "壁厚の下限"],
	["clearanceMm", "隙間の下限"],
	["bedX", "台の幅 X"],
	["bedY", "台の奥行 Y"],
	["bedZ", "造形高さ Z"],
	["marginMm", "台の余白", 0],
] as const;
export function readPrint(form: HTMLFormElement): PrintOptions {
	const data = new FormData(form);
	const get = (key: string) => data.get(key)?.toString().trim();
	const num = (key: string) => (get(key) ? Number(get(key)) : undefined);
	const profile: Record<string, unknown> = {
		material: get("material") || undefined,
	};
	for (const [key] of fields)
		if (!key.startsWith("bed")) profile[key] = num(key);
	const bed = ["bedX", "bedY", "bedZ"].map(num);
	if (bed.some((n) => n !== undefined)) {
		if (bed.some((n) => !n))
			throw Error("台の幅、奥行、造形高さをすべて指定してください");
		profile.bedMm = bed;
	}
	const [x, y, z] = ["rotateX", "rotateY", "rotateZ"].map((k) =>
		MathUtils.degToRad(num(k) ?? 0),
	);
	let protectedFaces: unknown;
	try {
		protectedFaces = JSON.parse(get("protectedFaces") || "[]");
	} catch {
		throw Error("保護面の JSON を確認してください");
	}
	const parsed = printOptions.safeParse({
		profileId: "fdm",
		profile,
		protectedFaces,
		unitMode: get("unitMode"),
		allowSplit: data.has("allowSplit"),
		orientation:
			get("orientation") === "fixed"
				? {
						mode: "fixed",
						rotation: new Quaternion()
							.setFromEuler(new Euler(x, y, z, "ZYX"))
							.toArray(),
					}
				: undefined,
	});
	if (!parsed.success)
		throw Error(
			`印刷条件を確認してください　${parsed.error.issues[0]?.path.join(".")}`,
		);
	return parsed.data;
}
export function PrintSettings({ assistant = false }: { assistant?: boolean }) {
	return (
		<fieldset className="printSettings">
			<label>
				印刷単位
				<select name="unitMode" defaultValue="undecided">
					<option value="undecided">未定（部品別に仮比較）</option>
					<option value="single">一体で印刷</option>
					<option value="separate">部品ごとに印刷</option>
				</select>
			</label>
			{assistant && (
				<label>
					<input type="checkbox" name="allowSplit" /> 部品の追加分割を許可
				</label>
			)}
			<details>
				<summary>FDM 条件と固定角度</summary>
				<p>長さは mm、角度は水平から。未入力の機種条件は未確認です。</p>
				<div>
					{fields.map(([name, label, val]) => (
						<label key={name}>
							{label}
							<input
								name={name}
								type="number"
								step="any"
								defaultValue={val}
								placeholder="未設定"
							/>
						</label>
					))}
					<label>
						材料
						<input name="material" maxLength={60} placeholder="未設定" />
					</label>
				</div>
				<label>
					姿勢
					<select name="orientation">
						<option value="axis6">6 方向を比較</option>
						<option value="fixed">角度を固定（X → Y → Z）</option>
					</select>
				</label>
				<div>
					{["X", "Y", "Z"].map((k) => (
						<label key={k}>
							{k} 軸回転 (°)
							<input
								type="number"
								name={`rotate${k}`}
								step="any"
								defaultValue={0}
							/>
						</label>
					))}
				</div>
				<label>
					台に触れさせない面（JSON）
					<input
						name="protectedFaces"
						placeholder='[{"part":"body","pointMm":[0,0,0],"normal":[0,0,-1]}]'
					/>
				</label>
			</details>
			<small>
				サポート材を減らすための比較です。ゼロ必須の判定にはスライサーが必要です。
			</small>
		</fieldset>
	);
}
