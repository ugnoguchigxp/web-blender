import { Box3, Vector3, type Vector3Tuple } from "three";
import { Playback } from "../../web/src/animation/playback";
import { animationStage } from "../../web/src/animation/stage";
import { parseGlb } from "../../web/src/glb";
import { embeddedHash, type resolveControls } from "./controls";

export type Bounds = [Vector3Tuple, Vector3Tuple];
export type PreviewControls = ReturnType<typeof resolveControls> | undefined;

declare global {
	interface Window {
		drawGlb: (
			name: "before" | "after",
			controls: PreviewControls,
			bounds?: Bounds,
		) => Promise<Bounds>;
	}
}

window.drawGlb = async (name, controls, reference) => {
	const file = await fetch(`/${name}.glb`);
	if (!file.ok) throw Error("プレビュー用 GLB の取得に失敗しました。");
	const gltf = await parseGlb(await file.arrayBuffer());
	const player = new Playback(gltf);
	if (controls) player.setProfile({ ...controls, sha256: embeddedHash });
	if (player.idle) player.select(player.idle.index);
	const canvas = document.querySelector("canvas");
	const title = document.querySelector("header");
	if (!canvas || !title) throw Error("プレビューの表示先がありません。");
	title.textContent = name === "before" ? "圧縮前" : "配布用 GLB";
	const stage = animationStage(canvas, () => {});
	const bounds = stage.show(
		player,
		reference &&
			new Box3(new Vector3(...reference[0]), new Vector3(...reference[1])),
	);
	stage.frame("full");
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
	);
	return [bounds.min.toArray(), bounds.max.toArray()];
};
