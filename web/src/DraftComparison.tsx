import { useEffect, useState } from "react";
import * as T from "three";
import { pinned } from "./sceneLink";
import { clean, loadGlb } from "./viewport";

// Both columns use the same orthographic camera and world origin. Independently
// auto-fitting the two models would hide changes to size and position.
async function compare(before: string, after: string, signal: AbortSignal) {
	const originals = await Promise.all(
		[before, after].map((url) => loadGlb(url, signal)),
	);
	const models = originals.map((m) => m.scene);
	const bounds = new T.Box3();
	for (const model of models) bounds.expandByObject(model);
	const radius = bounds.getBoundingSphere(new T.Sphere()).radius * 1.05;
	const center = bounds.getCenter(new T.Vector3());
	if (!radius || signal.aborted) return;
	const renderer = new T.WebGLRenderer({ antialias: true });
	try {
		renderer.setSize(960, 960);
		renderer.setClearColor(0xf1f4fa);
		renderer.setScissorTest(true);
		const world = new T.Scene();
		const light = new T.DirectionalLight(0xfffaf6, 2);
		light.position.set(2, -3, 5);
		world.add(light, new T.AmbientLight(0xf6f9ff, 1.45));
		const camera = new T.OrthographicCamera(
			-radius,
			radius,
			radius,
			-radius,
			0.001,
			10 * radius,
		);
		camera.up.set(0, 0, 1);
		for (const [column, model] of models.entries()) {
			world.add(model);
			for (const [row, direction] of [
				new T.Vector3(1, 0, 0),
				new T.Vector3(1, -1.8, 1),
			].entries()) {
				camera.position
					.copy(direction)
					.setLength(4 * radius)
					.add(center);
				camera.lookAt(center);
				renderer.setViewport(column * 480, row * 480, 480, 480);
				renderer.setScissor(column * 480, row * 480, 480, 480);
				renderer.render(world, camera);
			}
			world.remove(model);
		}
		return renderer.domElement.toDataURL();
	} finally {
		for (const model of models) clean(model);
		renderer.dispose();
		renderer.forceContextLoss();
	}
}

export function DraftComparison({
	id,
	parent,
	base,
}: {
	id: string;
	parent?: string;
	base: number;
}) {
	const [image, setImage] = useState<string>();
	const [error, setError] = useState(false);
	useEffect(() => {
		const controller = new AbortController();
		const original = parent
			? `/api/candidates/${parent}/files/glb`
			: `/api/revisions/${base}/glb`;
		compare(original, `/api/candidates/${id}/files/glb`, controller.signal)
			.then((data) => {
				if (!controller.signal.aborted) {
					setImage(data);
					setError(!data);
				}
			})
			.catch(() => {
				if (!controller.signal.aborted) setError(true);
			});
		return () => controller.abort();
	}, [id, parent, base]);
	if (error)
		return (
			<small>
				比較元の3D表示を取得できません。案の四面図を確認してください。
			</small>
		);
	return image ? (
		<figure className="draftCompare">
			<figcaption>
				<span>{parent ? "前の案" : "保存版"}</span>
				<span>今回の案</span>
			</figcaption>
			<img src={image} alt="同じ倍率で斜めと横から比較" />
		</figure>
	) : (
		<small>同じ倍率の比較画像を準備中…</small>
	);
}

// The same stable ordering is passed to the planner as partNumbers. Project
// the part centers into the actual front view to keep labels aligned.
export function PartGuide({ base, parent }: { base: number; parent?: string }) {
	const [image, setImage] = useState<string>();
	useEffect(() => {
		const controller = new AbortController();
		const source = parent
			? `/api/candidates/${parent}`
			: `/api/revisions/${base}`;
		async function draw() {
			const meta = await fetch(pinned(source), { signal: controller.signal });
			if (!meta.ok) return;
			const data = await meta.json();
			const ids = data.context?.partIds ?? data.partIds;
			if (!ids) return;
			const { scene } = await loadGlb(
				source + (parent ? "/files/glb" : "/glb"),
				controller.signal,
			);
			const bounds = new T.Box3().setFromObject(scene);
			const center = bounds.getCenter(new T.Vector3());
			const radius = bounds.getBoundingSphere(new T.Sphere()).radius * 1.12;
			if (!radius || controller.signal.aborted) return;
			const renderer = new T.WebGLRenderer({ antialias: true });
			try {
				const world = new T.Scene();
				const light = new T.DirectionalLight(0xffffff, 2);
				light.position.set(3, -5, 4);
				world.add(scene, light, new T.AmbientLight(0xffffff, 1.5));
				const camera = new T.OrthographicCamera(
					-radius,
					radius,
					radius,
					-radius,
					0.001,
					10 * radius,
				);
				camera.up.set(0, 0, 1);
				camera.position.copy(center).add(new T.Vector3(0, -4 * radius, 0));
				camera.lookAt(center);
				renderer.setSize(640, 640);
				renderer.setClearColor(0xf1f4fa);
				renderer.render(world, camera);
				const canvas = document.createElement("canvas");
				canvas.width = canvas.height = 640;
				const ctx = canvas.getContext("2d");
				if (!ctx) return;
				ctx.drawImage(renderer.domElement, 0, 0);
				ctx.font = "bold 30px sans-serif";
				ctx.textAlign = "center";
				ctx.textBaseline = "middle";
				ctx.fillStyle = "#224060";
				ctx.fillText("正面　　右 →", 320, 34);
				for (const [i, name] of Object.keys(ids).entries()) {
					const mesh = scene.getObjectByName(name);
					if (!mesh) continue;
					const point = new T.Box3()
						.setFromObject(mesh)
						.getCenter(new T.Vector3())
						.project(camera);
					const x = (1 + point.x) * 320,
						y = (1 - point.y) * 320;
					ctx.beginPath();
					ctx.arc(x, y, 23, 0, Math.PI * 2);
					ctx.fillStyle = "#143b69";
					ctx.fill();
					ctx.strokeStyle = "white";
					ctx.lineWidth = 3;
					ctx.stroke();
					ctx.fillStyle = "white";
					ctx.fillText(String(i + 1), x, y);
				}
				if (!controller.signal.aborted) setImage(canvas.toDataURL());
			} finally {
				clean(scene);
				renderer.dispose();
				renderer.forceContextLoss();
			}
		}
		void draw().catch(() => {
			if (!controller.signal.aborted) setImage("");
		});
		return () => controller.abort();
	}, [base, parent]);
	return image ? (
		<img src={image} alt="部品番号を付けた正面図。右は X の正方向" />
	) : null;
}
