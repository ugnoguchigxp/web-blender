import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
	TransformControls,
	type TransformControlsMode,
} from "three/addons/controls/TransformControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
	type Change,
	center,
	type Scene,
	type Vec,
} from "../../shared/schemas/scene";

export type Mode = "select" | TransformControlsMode;
const views = {
	iso: [1.05, -1.8, 1.08],
	front: [0, -1, 0],
	right: [1, 0, 0],
	top: [0, -0.00001, 1],
} satisfies Record<string, Vec>;
export type View = keyof typeof views;
const V = T.Vector3;
function clean(root: T.Object3D) {
	root.traverse((o) => {
		if (o instanceof T.Mesh || o instanceof T.Line) {
			o.geometry.dispose();
			for (const m of [o.material].flat()) m.dispose();
		}
	});
	root.removeFromParent();
}
export function viewport(
	canvas: HTMLCanvasElement,
	actions: {
		select: (part: string | null, revision: number) => void;
		edit: (op: Change, revision: number) => void;
		loaded: (revision: number) => void;
	},
) {
	const renderer = new T.WebGLRenderer({
		canvas,
		alpha: true,
		antialias: true,
	});
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
	renderer.shadowMap.enabled = true;
	const world = new T.Scene();
	const camera = new T.PerspectiveCamera(32, 1, 0.01, 1e6);
	camera.up.set(0, 0, 1);
	camera.position.set(100, -180, 120);
	const orbit = new OrbitControls(camera, canvas);
	orbit.enableDamping = true;
	orbit.dampingFactor = 0.16;
	const maker = new T.PMREMGenerator(renderer);
	const room = new RoomEnvironment();
	const env = maker.fromScene(room);
	world.environment = env.texture;
	world.environmentIntensity = 0.52;
	room.dispose();
	maker.dispose();
	const key = new T.DirectionalLight(0xfff4ee, 2);
	key.castShadow = true;
	key.shadow.mapSize.set(1024, 1024);
	key.shadow.normalBias = 0.15;
	const rim = new T.DirectionalLight(0xd5e7ff, 1.35);
	rim.position.set(3, 4, 5);
	world.add(key, key.target, rim, new T.AmbientLight(0xecf3ff, 0.45));
	const plane = new T.Mesh(
		new T.PlaneGeometry(1, 1),
		new T.ShadowMaterial({ opacity: 0.24, depthWrite: false }),
	);
	plane.receiveShadow = true;
	world.add(plane);
	const grid = new T.GridHelper(46, 46, 0x8595ad, 0x728197);
	grid.material.transparent = true;
	grid.material.opacity = 0.3;
	grid.material.depthWrite = false;
	grid.rotation.x = Math.PI / 2;
	world.add(grid);
	const tool = new TransformControls(camera, canvas);
	tool.setSize(0.86);
	const helper = tool.getHelper();
	const pivot = new T.Group();
	world.add(pivot, helper);
	let focus: string | null = null;
	let root: T.Object3D | null = null;
	let data: Scene | null = null;
	let mode: Mode = "select";
	let wire = false;
	const nodes = new Map<string, T.Object3D>();
	const edges = new Map<string, T.LineSegments[]>();
	let held: { node: T.Object3D; parent: T.Object3D } | null = null;
	let fetchController: AbortController | undefined;
	let drawnRevision = 0;
	const names = new WeakMap<T.Object3D, string>();
	let requestedRevision = 0;
	let dragging = false;
	let gesture: { part: string; revision: number; mode: Mode } | null = null;
	const base = new V();
	const bounds = new T.Box3();
	const aim = new V();
	let radius = 1;

	function resetPivot() {
		pivot.position.copy(base);
		pivot.quaternion.identity();
		pivot.scale.setScalar(1);
		pivot.updateMatrixWorld();
	}
	function release() {
		if (!held) return;
		resetPivot();
		held.parent.attach(held.node);
		held = null;
	}
	function cancelGesture() {
		gesture = null;
		if (!tool.dragging) return;
		tool.axis = null;
		tool.pointerUp(null);
		resetPivot();
		schedule();
	}
	function configure() {
		cancelGesture();
		schedule();
		release();
		tool.detach();
		const part = focus && data?.report.parts[focus];
		const node = focus ? nodes.get(focus) : undefined;
		if (part && node?.parent && mode !== "select") {
			base.fromArray(center(part));
			resetPivot();
			held = { node, parent: node.parent };
			pivot.attach(node);
			tool.setMode(mode);
			tool.attach(pivot);
		}
		for (const [name, lines] of edges)
			for (const line of lines) {
				const mat = line.material as T.LineBasicMaterial;
				mat.color.set(name === focus ? 0x86d2ff : 0x162635);
				mat.opacity = name === focus ? 1 : 0.45;
				line.visible = !wire || name === focus;
			}
	}
	tool.addEventListener("dragging-changed", (e) => {
		orbit.enabled = !e.value;
		if (e.value) {
			dragging = true;
			gesture =
				focus && data ? { part: focus, revision: data.revision, mode } : null;
		} else gesture = null;
	});
	tool.addEventListener("mouseUp", () => {
		if (
			!tool.enabled ||
			!gesture ||
			!data ||
			!focus ||
			gesture.part !== focus ||
			gesture.revision !== data.revision ||
			gesture.mode !== mode
		)
			return;
		const delta = pivot.position.clone().sub(base);
		const rotation = new T.Euler().setFromQuaternion(pivot.quaternion, "ZYX");
		const degrees: Vec = [rotation.x, rotation.y, rotation.z].map(
			T.MathUtils.radToDeg,
		) as Vec;
		const factors = pivot.scale.toArray();
		// The preview is transient. Only the newly measured mesh becomes authoritative.
		resetPivot();
		schedule();
		if (mode === "translate" && delta.length() > 1e-5)
			actions.edit(
				{ type: mode, part: focus, deltaMm: delta.toArray() },
				data.revision,
			);
		if (mode === "scale" && factors.some((n) => Math.abs(1 - n) > 1e-5))
			actions.edit({ type: mode, part: focus, factors }, data.revision);
		if (mode === "rotate" && degrees.some((n) => Math.abs(n) > 1e-5))
			actions.edit({ type: mode, part: focus, degrees }, data.revision);
	});
	let start = new T.Vector2();
	const down = (e: PointerEvent) => {
		dragging = false;
		start = new T.Vector2(e.clientX, e.clientY);
	};
	const up = (e: PointerEvent) => {
		if (
			!tool.enabled ||
			e.button !== 0 ||
			!data ||
			dragging ||
			start.distanceTo(new T.Vector2(e.clientX, e.clientY)) > 4
		)
			return;
		const r = canvas.getBoundingClientRect();
		const ray = new T.Raycaster();
		ray.setFromCamera(
			new T.Vector2(
				((e.clientX - r.left) * 2) / r.width - 1,
				1 - ((e.clientY - r.top) * 2) / r.height,
			),
			camera,
		);
		const hits = ray.intersectObjects([...nodes.values()], true);
		let object: T.Object3D | null =
			hits.find((h) => h.object instanceof T.Mesh)?.object ?? null;
		while (object && !names.has(object)) object = object.parent;
		actions.select(object ? (names.get(object) ?? null) : null, data.revision);
	};
	canvas.addEventListener("pointerdown", down, true);
	canvas.addEventListener("pointerup", up);
	canvas.addEventListener("pointercancel", cancelGesture);
	canvas.addEventListener("lostpointercapture", cancelGesture);

	function frame(view?: View) {
		const dir = view
			? new V(...views[view])
			: camera.position.clone().sub(orbit.target);
		const distance = (radius * 4.12) / Math.min(1, camera.aspect);
		orbit.target.copy(aim);
		camera.position.copy(aim).addScaledVector(dir.normalize(), distance);
		orbit.update();
	}
	const resize = new ResizeObserver(() => {
		const w = canvas.clientWidth,
			h = canvas.clientHeight;
		if (!w || !h) return;
		renderer.setSize(w, h, false);
		schedule();
		// Keep the apparent size relative to the shorter edge, including a
		// desktop viewport narrowed to phone width. Preserve direction and pan.
		const aspect = w / h;
		if (root) {
			const ratio = Math.min(1, camera.aspect) / Math.min(1, aspect);
			camera.position.sub(orbit.target).multiplyScalar(ratio).add(orbit.target);
			orbit.update();
		}
		camera.aspect = aspect;
		camera.updateProjectionMatrix();
	});
	resize.observe(canvas);
	let id = 0;
	function schedule() {
		if (id) return;
		id = requestAnimationFrame(() => {
			id = 0;
			orbit.update();
			renderer.render(world, camera);
			if (
				data &&
				data.revision === requestedRevision &&
				data.revision !== drawnRevision
			) {
				drawnRevision = data.revision;
				actions.loaded(drawnRevision);
			}
		});
	}
	orbit.addEventListener("change", schedule);
	tool.addEventListener("change", schedule);
	schedule();

	function shade() {
		for (const node of nodes.values())
			node.traverse((child) => {
				if (child instanceof T.Mesh)
					for (const m of [child.material].flat()) m.wireframe = wire;
			});
	}
	return {
		frame,
		cancelGesture,
		enable(on: boolean) {
			if (!on) cancelGesture();
			tool.enabled = on;
		},
		grid(on: boolean) {
			grid.visible = on;
			schedule();
		},
		wire(on: boolean) {
			if (wire === on) return;
			wire = on;
			shade();
			configure();
		},
		mode(next: Mode) {
			if (mode === next) return;
			mode = next;
			configure();
		},
		select(name: string | null) {
			if (focus !== name) {
				focus = name;
				configure();
			}
		},
		isCurrent(revision: number) {
			return requestedRevision === revision;
		},
		async load(next: Scene) {
			if (requestedRevision === next.revision) return;
			requestedRevision = next.revision;
			cancelGesture();
			tool.enabled = false;
			fetchController?.abort();
			fetchController = new AbortController();
			const { signal } = fetchController;
			const response = await fetch(`/api/revisions/${next.revision}/glb`, {
				signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
			});
			if (signal.aborted) return;
			if (!response.ok) throw new Error("GLB を取得できません");
			const manager = new T.LoadingManager();
			manager.setURLModifier((url) => {
				if (!url.startsWith("blob:") && !url.startsWith("data:"))
					throw new Error("外部参照を含む GLB");
				return url;
			});
			const gltf = await new GLTFLoader(manager).parseAsync(
				await response.arrayBuffer(),
				"",
			);
			const model = gltf.scene;
			if (signal.aborted) {
				clean(model);
				return;
			}
			const first = !root;
			release();
			tool.detach();
			if (root) clean(root);
			nodes.clear();
			edges.clear();
			root = model;
			data = next;
			// GLB [x,z,-y] metres -> the source's right-handed Z-up millimetres.
			model.rotation.x = Math.PI / 2;
			model.scale.setScalar(1000);
			world.add(model);
			model.updateMatrixWorld(true);
			// Loader-generated names may have suffixes, and a group can share a
			// name with a part. Only a GLB node with a mesh is an editable part.
			model.traverse((node) => {
				const index = gltf.parser.associations.get(node)?.nodes;
				if (index === undefined) return;
				const def = gltf.parser.json.nodes[index] as {
					mesh?: number;
					name?: string;
				};
				if (
					def.mesh === undefined ||
					!def.name ||
					!Object.hasOwn(next.report.parts, def.name)
				)
					return;
				nodes.set(def.name, node);
				names.set(node, def.name);
			});
			if (nodes.size !== Object.keys(next.report.parts).length)
				throw new Error("GLB と部品一覧が一致しません");
			for (const [name, node] of nodes) {
				const lines: T.LineSegments[] = [];
				node.traverse((obj) => {
					if (!(obj instanceof T.Mesh)) return;
					obj.castShadow = true;
					obj.receiveShadow = true;
					const line = new T.LineSegments(
						new T.EdgesGeometry(obj.geometry, 28),
						new T.LineBasicMaterial({ transparent: true }),
					);
					obj.add(line);
					lines.push(line);
				});
				edges.set(name, lines);
			}
			bounds.setFromObject(model);
			bounds.getCenter(aim);
			const previous = radius;
			radius = Math.max(0.001, bounds.getSize(new V()).length() / 2);
			const step = 10 ** Math.round(Math.log10(radius / 8));
			grid.scale.setScalar(step);
			grid.position.set(
				Math.round(aim.x / step) * step,
				Math.round(aim.y / step) * step,
				0,
			);
			plane.scale.setScalar(radius * 6);
			plane.position.set(aim.x, aim.y, bounds.min.z - radius * 0.0001);
			key.position.copy(aim).add(new V(-2, -3, 5).multiplyScalar(radius));
			key.target.position.copy(aim);
			const s = radius * 1.4;
			Object.assign(key.shadow.camera, {
				left: -s,
				right: s,
				bottom: -s,
				top: s,
				near: 0.01,
				far: radius * 12,
			});
			key.shadow.camera.updateProjectionMatrix();
			camera.near = radius * 0.001;
			camera.far = radius * 500;
			camera.updateProjectionMatrix();
			orbit.minDistance = radius * 0.06;
			orbit.maxDistance = radius * 100;
			if (
				first ||
				radius / previous > 1.6 ||
				previous / radius > 1.6 ||
				aim.distanceTo(orbit.target) > radius
			)
				frame(first ? "iso" : undefined);
			shade();
			configure();
		},
		dispose() {
			fetchController?.abort();
			cancelGesture();
			orbit.removeEventListener("change", schedule);
			tool.removeEventListener("change", schedule);
			cancelAnimationFrame(id);
			canvas.removeEventListener("pointerdown", down, true);
			canvas.removeEventListener("pointerup", up);
			canvas.removeEventListener("pointercancel", cancelGesture);
			canvas.removeEventListener("lostpointercapture", cancelGesture);
			resize.disconnect();
			release();
			tool.detach();
			tool.dispose();
			orbit.dispose();
			if (root) clean(root);
			clean(grid);
			clean(plane);
			key.shadow.dispose();
			env.dispose();
			renderer.dispose();
		},
	};
}
