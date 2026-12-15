import { useEffect, useRef, useState } from "react";
import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type {
	PrintFinding,
	PrintPose,
	PrintProfile,
} from "../../shared/schemas/print";
import { clean, loadGlb } from "./viewport";

// Intersect the displayed mesh with the two sample planes, in print coordinates.
function contour(model: T.Group, z: number, color: number) {
	const points: T.Vector3[] = [];
	model.traverseVisible((mesh) => {
		if (!(mesh instanceof T.Mesh)) return;
		const { index, attributes } = mesh.geometry as T.BufferGeometry;
		const positions = attributes.position;
		if (!positions) return;
		const vertex = (i: number) => {
			return new T.Vector3()
				.fromBufferAttribute(positions, index ? index.getX(i) : i)
				.applyMatrix4(mesh.matrixWorld);
		};
		for (let i = 0; i < (index?.count ?? positions.count); i += 3) {
			const a = vertex(i),
				b = vertex(i + 1),
				c = vertex(i + 2);
			function cut(u: T.Vector3, v: T.Vector3) {
				if (u.z < z !== v.z < z)
					points.push(u.clone().lerp(v, (z - u.z) / (v.z - u.z)));
			}
			cut(a, b);
			cut(b, c);
			cut(c, a);
		}
	});
	const lines = new T.LineSegments(
		new T.BufferGeometry().setFromPoints(points),
		new T.LineBasicMaterial({ color, depthTest: false }),
	);
	lines.renderOrder = 2;
	return lines;
}
export function PrintPreview({
	url,
	part,
	pose,
	finding,
	profile,
}: {
	url: string;
	part: string;
	pose: PrintPose;
	finding?: PrintFinding;
	profile: PrintProfile;
}) {
	const ref = useRef<HTMLCanvasElement>(null);
	const [assembly, showAssembly] = useState(false);
	const [error, fail] = useState("");
	useEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		const abort = new AbortController();
		const world = new T.Scene();
		const camera = new T.PerspectiveCamera(35, 1, 0.01, 100000);
		camera.up.set(0, 0, 1);
		let renderer: T.WebGLRenderer | undefined;
		let orbit: OrbitControls | undefined;
		const draw = () => renderer?.render(world, camera);
		const observer = new ResizeObserver(() => {
			const { clientWidth: w, clientHeight: h } = canvas;
			if (!w || !h) return;
			camera.aspect = w / h;
			camera.updateProjectionMatrix();
			renderer?.setSize(w, h, false);
			draw();
		});
		fail("");
		loadGlb(url, abort.signal)
			.then((gltf) => {
				const model = gltf.scene;
				if (abort.signal.aborted) {
					clean(model);
					return;
				}
				const group = new T.Group();
				group.add(model);
				world.add(group);
				const box = new T.Box3();
				if (!assembly) {
					group.quaternion.fromArray(pose.rotation).normalize();
					group.position.fromArray(pose.translationMm);
				}
				group.updateMatrixWorld(true);
				model.traverse((node) => {
					const index = gltf.parser.associations.get(node)?.nodes;
					if (index === undefined) return;
					const def = gltf.parser.json.nodes[index];
					if (def.mesh === undefined) return;
					node.visible = assembly || def.name === part;
					if (node.visible) box.expandByObject(node, true);
				});
				if (box.isEmpty()) throw Error("プレビュー対象の部品がありません");
				const center = box.getCenter(new T.Vector3()),
					size = box.getSize(new T.Vector3()).length();
				const key = new T.DirectionalLight(0xffffff, 2.5);
				key.position.set(30, -50, 80);
				world.add(key, new T.HemisphereLight(0xffffff, 0x8791ac, 1.9));
				const grid = new T.GridHelper(size * 1.6, 16, 0x738ba8, 0x414d5c);
				grid.rotation.x = Math.PI / 2;
				grid.position.set(center.x, center.y, assembly ? box.min.z : 0);
				world.add(grid);
				const point = assembly ? finding?.designPointMm : finding?.printPointMm;
				if (point) {
					const marker = new T.Mesh(
						new T.SphereGeometry(size * 0.017),
						new T.MeshBasicMaterial({ color: 0xff6850, depthTest: false }),
					);
					marker.position.fromArray(point);
					marker.renderOrder = 3;
					world.add(marker);
					if (!assembly && finding?.layerIndex !== undefined) {
						const i = finding.layerIndex,
							first = profile.firstLayerMm ?? profile.layerMm;
						if (i > 0)
							world.add(
								contour(
									model,
									i === 1 ? first / 2 : first + (i - 1.5) * profile.layerMm,
									0x74def7,
								),
							);
						world.add(contour(model, point[2], 0xffb442));
					}
				}
				renderer = new T.WebGLRenderer({
					canvas,
					alpha: true,
					antialias: true,
				});
				renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
				camera.position
					.set(1, -1.6, 1)
					.normalize()
					.multiplyScalar(size * 1.85)
					.add(center);
				orbit = new OrbitControls(camera, canvas);
				orbit.target.copy(center);
				orbit.update();
				orbit.addEventListener("change", draw);
				observer.observe(canvas);
			})
			.catch(() => {
				if (!abort.signal.aborted)
					fail("3D 表示を読み込めません。下の測定値をご確認ください");
			});
		return () => {
			abort.abort();
			observer.disconnect();
			orbit?.dispose();
			clean(world);
			renderer?.dispose();
		};
	}, [assembly, url, part, pose, finding, profile]);
	return (
		<div className="printPreview">
			<div className="printBar">
				<button
					type="button"
					aria-pressed={!assembly}
					onClick={() => showAssembly(false)}
				>
					印刷時
				</button>
				<button
					type="button"
					aria-pressed={assembly}
					onClick={() => showAssembly(true)}
				>
					使用時
				</button>
				<small>{assembly ? "組み立て位置" : "上が +Z ・ 格子が印刷台"}</small>
			</div>
			{error ? <p role="alert">{error}</p> : null}
			<canvas ref={ref} aria-label="印刷姿勢と指摘位置" />
			{!assembly && finding?.layerIndex !== undefined && (
				<small>
					<span style={{ color: "#ffb442" }}>現在の層</span>　
					<span style={{ color: "#74def7" }}>直下の層</span>
					　赤い点は指摘の代表位置
				</small>
			)}
		</div>
	);
}
