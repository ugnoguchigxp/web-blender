import { ImagePlus, Images, X } from "lucide-react";
import { useState } from "react";
import type { Change, Scene } from "../../shared/schemas/scene";
import {
	assetId,
	type SurfaceTexture,
	textureLimit,
	textureProjection,
} from "../../shared/schemas/texture";
import { pinned } from "./sceneLink";
import "./texture.css";

const maps = [
	["baseColor", "色"],
	["normal", "凹凸"],
	["roughnessMap", "粗さ"],
] as const;
const picture = (id: string) => pinned(`/api/textures/${id}`);
const defaults: SurfaceTexture = {
	baseColor: "",
	name: "",
	projection: "front",
	repeat: 1,
	roughness: 0.78,
	normalScale: 0.5,
};

function grouped(scene: Scene) {
	const all = new Map<string, { texture: SurfaceTexture; parts: string[] }>();
	for (const [part, id] of Object.entries(scene.partIds)) {
		const t = scene.textures?.[id];
		if (!t) continue;
		const entry = all.get(t.baseColor) ?? { texture: t, parts: [] };
		entry.parts.push(part);
		all.set(t.baseColor, entry);
	}
	return Array.from(all.values());
}

export function TextureOverview({
	scene,
	select,
}: {
	scene: Scene;
	select: (name: string) => void;
}) {
	const groups = grouped(scene);
	if (!groups.length) return null;
	return (
		<>
			<h2>
				<Images size={15} />
				テクスチャー<span className="count">{groups.length}</span>
			</h2>
			<div className="textureLibrary">
				{groups.map(({ texture, parts }) => {
					const part = parts.sort(
						(a, b) =>
							(scene.report.parts[b]?.tris ?? 0) -
							(scene.report.parts[a]?.tris ?? 0),
					)[0];
					if (!part) return null;
					return (
						<button
							type="button"
							key={texture.baseColor}
							title={`${part} を選択`}
							onClick={() => select(part)}
						>
							<img alt="" src={picture(texture.baseColor)} />
							<span>{texture.name}</span>
							<small>{parts.length} 部品</small>
						</button>
					);
				})}
			</div>
		</>
	);
}

async function upload(file: File) {
	if (file.size > textureLimit)
		throw Error("8 MiB 以内のPNGを選択してください");
	const response = await fetch(pinned("/api/textures/png"), {
		method: "PUT",
		headers: { "Content-Type": "image/png" },
		body: file,
	});
	const result = await response.json();
	if (!response.ok) throw Error(result.error ?? "素材を取り込めません");
	return assetId.parse(result.hash);
}

export function TextureField({
	scene,
	part,
	id,
	edit,
}: {
	scene: Scene;
	part: string;
	id: string;
	edit: (change: Change) => void;
}) {
	const saved = scene.textures?.[id];
	const [draft, set] = useState(saved ?? defaults);
	const [working, wait] = useState(false);
	const [error, fail] = useState("");
	const choices = grouped(scene);
	const [also, share] = useState(false);
	const peers = Object.entries(scene.textures ?? {}).filter(
		([key, t]) => key !== id && t.baseColor === saved?.baseColor,
	);
	const dirty = JSON.stringify(draft) !== JSON.stringify(saved ?? defaults);
	function commit(texture: SurfaceTexture | null) {
		const bindings = [{ part: id, texture }];
		if (also && texture) {
			for (const [key, t] of peers) {
				// The existing UVs, tint and mapping belong to each individual part.
				bindings.push({
					part: key,
					texture: {
						...t,
						name: texture.name,
						baseColor: texture.baseColor,
						normal: texture.normal,
						roughnessMap: texture.roughnessMap,
						roughness: texture.roughness,
						normalScale: texture.normalScale,
					},
				});
			}
		}
		edit({ type: "texture", bindings });
	}
	return (
		<details className="textureField">
			<summary>
				{saved ? (
					<img alt="" src={picture(saved.baseColor)} />
				) : (
					<ImagePlus size={17} />
				)}
				<span>
					テクスチャー<small>{saved?.name ?? "PNG を追加"}</small>
				</span>
			</summary>
			<fieldset disabled={working}>
				{choices.length > 0 && (
					<label>
						作品の素材
						<select
							value={draft.baseColor}
							onChange={(e) => {
								const item = choices.find(
									(c) => c.texture.baseColor === e.target.value,
								);
								if (!item) return;
								const t = item.texture;
								set({
									...t,
									projection: draft.projection,
									uv: draft.uv,
									repeat: draft.repeat,
								});
							}}
						>
							{!choices.some(
								(c) => c.texture.baseColor === draft.baseColor,
							) && (
								<option value={draft.baseColor}>{draft.name || "選択…"}</option>
							)}
							{choices.map(({ texture }) => (
								<option key={texture.baseColor} value={texture.baseColor}>
									{texture.name}
								</option>
							))}
						</select>
					</label>
				)}
				<div className="textureSlots">
					{maps.map(([key, label]) => {
						const hash = draft[key];
						return (
							<div key={key}>
								<label>
									{hash ? (
										<img src={picture(hash)} alt="" />
									) : (
										<ImagePlus size={18} />
									)}
									{label}
									<input
										type="file"
										aria-label={`${label}のPNG`}
										accept="image/png"
										onChange={async (e) => {
											const file = e.target.files?.[0];
											e.target.value = "";
											if (!file) return;
											wait(true);
											fail("");
											try {
												const next = await upload(file);
												set((prev) => ({
													...prev,
													[key]: next,
													...(key === "baseColor"
														? {
																name:
																	file.name
																		.replace(/\.png$/i, "")
																		.trim()
																		.slice(0, 80) || part,
																tint: undefined,
															}
														: {}),
													...(key === "roughnessMap" ? { roughness: 1 } : {}),
												}));
											} catch (e) {
												fail(
													e instanceof Error
														? e.message
														: "素材を読み込めません",
												);
											} finally {
												wait(false);
											}
										}}
									/>
								</label>
								{key !== "baseColor" && hash && (
									<button
										type="button"
										aria-label={`${label}の画像を外す`}
										onClick={() => set({ ...draft, [key]: undefined })}
									>
										<X size={11} />
									</button>
								)}
							</div>
						);
					})}
				</div>
				<label>
					貼り方
					<select
						value={draft.projection}
						onChange={(e) => {
							const projection = textureProjection.parse(e.target.value);
							set({
								...draft,
								projection,
								uv: projection === "uv" ? saved?.uv : undefined,
							});
						}}
					>
						{saved?.uv && <option value="uv">専用のUV</option>}
						<option value="front">正面</option>
						<option value="side">側面</option>
						<option value="top">上面</option>
						<option value="cylinder">円筒</option>
					</select>
				</label>
				<label>
					繰り返し
					<input
						type="number"
						min=".01"
						max="100"
						step=".01"
						value={draft.repeat}
						onChange={(e) => set({ ...draft, repeat: Number(e.target.value) })}
					/>
				</label>
				<label>
					{draft.roughnessMap ? "粗さの倍率" : "表面の粗さ"}
					<input
						type="range"
						min="0"
						max="1"
						step=".01"
						value={draft.roughness}
						onChange={(e) =>
							set({ ...draft, roughness: Number(e.target.value) })
						}
					/>
					<output>{draft.roughness.toFixed(2)}</output>
				</label>
				{draft.normal && (
					<label>
						凹凸の強さ
						<input
							type="range"
							min="0"
							max="2"
							step=".01"
							value={draft.normalScale}
							onChange={(e) =>
								set({ ...draft, normalScale: Number(e.target.value) })
							}
						/>
						<output>{draft.normalScale.toFixed(2)}</output>
					</label>
				)}
				{peers.length > 0 && peers.length < 256 && (
					<label className="textureGroup">
						<input
							type="checkbox"
							checked={also}
							onChange={(e) => share(e.target.checked)}
						/>
						同じ色画像の全{peers.length + 1}部品に質感を適用
					</label>
				)}
				{error && <p role="alert">{error}</p>}
				<div className="textureButtons">
					{saved && (
						<button type="button" onClick={() => commit(null)}>
							外す
						</button>
					)}
					{dirty && (
						<button
							type="button"
							onClick={() => {
								set(saved ?? defaults);
								share(false);
								fail("");
							}}
						>
							戻す
						</button>
					)}
					<button
						type="button"
						disabled={
							!dirty ||
							!draft.baseColor ||
							draft.repeat < 0.01 ||
							draft.repeat > 100
						}
						onClick={() => commit(draft)}
					>
						{working ? "読込中…" : "質感を保存"}
					</button>
				</div>
			</fieldset>
		</details>
	);
}
