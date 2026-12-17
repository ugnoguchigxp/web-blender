import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
	TransformControls,
	type TransformControlsMode,
} from "three/addons/controls/TransformControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
	type Change,
	center,
	rotationPoint,
	type Scene,
	type Vec,
} from "../../shared/schemas/scene";

import { parseGlb } from "./glb";
import { pinned } from "./sceneLink";
import { createStudioLighting, studioBackground } from "./studioLighting";

export type Mode = "select" | TransformControlsMode;
const views = {
	iso: [1.05, -1.8, 1.08],
	front: [0, -1, 0],
	right: [1, 0, 0],
	back: [0, 1, 0],
	top: [0, -0.00001, 1],
} satisfies Record<string, Vec>;
export type View = keyof typeof views;
const V = T.Vector3;
const surfaces = new WeakMap<
	T.Mesh,
	{ textured: T.MeshStandardMaterial; plain: T.MeshStandardMaterial }
>();

function showSurface(obj: T.Mesh, enabled: boolean) {
	let pair = surfaces.get(obj);
	if (!pair && !enabled && obj.material instanceof T.MeshStandardMaterial) {
		const source = obj.material.userData.formaSurface;
		if (!source) return;
		const pbr = source.original?.pbrMetallicRoughness;
		const plain = new T.MeshStandardMaterial({
			roughness: pbr?.roughnessFactor ?? 1,
			metalness: pbr?.metallicFactor ?? 0,
			side: obj.material.side,
		});
		if (pbr?.baseColorFactor) plain.color.fromArray(pbr.baseColorFactor);
		pair = { textured: obj.material, plain };
		surfaces.set(obj, pair);
	}
	if (pair) obj.material = enabled ? pair.textured : pair.plain;
}
function disposeMaterials(materials: Set<T.Material>) {
	const maps = new Set<T.Texture>();
	for (const material of materials) {
		for (const value of Object.values(material))
			if (value instanceof T.Texture) maps.add(value);
		material.dispose();
	}
	for (const map of maps) {
		map.dispose();
		if (typeof ImageBitmap !== "undefined" && map.image instanceof ImageBitmap)
			map.image.close();
	}
}
export function clean(root: T.Object3D) {
	const materials = new Set<T.Material>();
	root.traverse((o) => {
		if (o instanceof T.SkinnedMesh) o.skeleton?.dispose();
		if (o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points) {
			o.geometry.dispose();
			for (const m of [o.material].flat()) materials.add(m);
			const pair = o instanceof T.Mesh && surfaces.get(o);
			if (pair) {
				materials.add(pair.textured);
				materials.add(pair.plain);
				surfaces.delete(o);
			}
		}
	});
	disposeMaterials(materials);
	root.removeFromParent();
}

export async function fetchGlb(url: string, signal: AbortSignal) {
	const response = await fetch(pinned(url), {
		signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
	});
	if (!response.ok) throw new Error("GLB を取得できません");
	return response.arrayBuffer();
}
export async function loadGlb(url: string, signal: AbortSignal) {
	const gltf = await parseGlb(await fetchGlb(url, signal));
	gltf.scene.rotation.x = Math.PI / 2;
	gltf.scene.scale.setScalar(1000);
	return gltf;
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
	renderer.shadowMap.type = T.PCFShadowMap;
	// The directional shadow is independent of the view camera.
	renderer.shadowMap.autoUpdate = false;
	const world = new T.Scene();
	const perspective = new T.PerspectiveCamera(32, 1, 0.01, 1e6);
	const orthographic = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 1e6);
	let camera: T.PerspectiveCamera | T.OrthographicCamera = perspective;
	let aspect = 1;
	camera.up.set(0, 0, 1);
	camera.position.set(100, -180, 120);
	const orbit = new OrbitControls<T.PerspectiveCamera | T.OrthographicCamera>(
		camera,
		canvas,
	);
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
	const shadowSize = Math.min(2048, renderer.capabilities.maxTextureSize);
	key.shadow.mapSize.setScalar(shadowSize);
	const rim = new T.DirectionalLight(0xd5e7ff, 1.35);
	rim.position.set(3, 4, 5);
	const ambient = new T.AmbientLight(0xecf3ff, 0.45);
	world.add(key, key.target, rim, ambient);
	const studio = createStudioLighting(renderer, world, "z");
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
	let retiredRoot: T.Object3D | null = null;
	let overlay: T.Object3D | null = null;
	let overlayId = "";
	let overlayRequest: AbortController | undefined;
	let data: Scene | null = null;
	let mode: Mode = "select";
	let wire = false;
	let textures = true;
	let translucent = false;
	const originalMaterials = new WeakMap<
		T.Material,
		{ opacity: number; transparent: boolean; depthWrite: boolean }
	>();
	const nodes = new Map<string, T.Object3D>();
	const edges = new Map<string, T.LineSegments[]>();
	let held: { node: T.Object3D; parent: T.Object3D } | null = null;
	let fetchController: AbortController | undefined;
	let drawnRevision = 0;
	const names = new WeakMap<T.Object3D, string>();
	let requestedRevision = 0;
	let interactive = false;
	let dragging = false;
	let gesture: { part: string; revision: number; mode: Mode } | null = null;
	const base = new V();
	const bounds = new T.Box3();
	const dimensions = new T.Box3Helper(new T.Box3(), new T.Color(0xffcd7d));
	dimensions.visible = false;
	world.add(dimensions);
	let showDimensions = false;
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
		updateShadows();
	}
	let hidden = new Set<string>();
	function configure() {
		cancelGesture();
		schedule();
		release();
		tool.detach();
		for (const [name, node] of nodes) node.visible = !hidden.has(name);
		const node = focus && !hidden.has(focus) ? nodes.get(focus) : undefined;
		const part = node && focus && data?.report.parts[focus];
		tool.enabled = interactive && mode !== "select" && !!node;
		dimensions.visible = showDimensions && !!part;
		if (part) {
			dimensions.box.min.fromArray(part.bbox_min);
			dimensions.box.max.fromArray(part.bbox_max);
		}
		if (part && node?.parent && mode !== "select") {
			const id = data?.partIds[focus ?? ""];
			const rotationPivot = id ? data?.pivots[id] : undefined;
			base.fromArray(
				mode === "rotate"
					? rotationPoint(part, rotationPivot ?? "center")
					: center(part),
			);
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
				line.visible =
					(data?.textures || data?.engine === "glb@2") && textures && !wire
						? false
						: name === focus || !wire;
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
			!interactive ||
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
		updateShadows();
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
			!interactive ||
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
		const hits = ray.intersectObjects(
			[...nodes.values()].filter((node) => node.visible),
			true,
		);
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
		const distance = (radius * 4.12) / Math.min(1, aspect);
		orbit.target.copy(aim);
		camera.position.copy(aim).addScaledVector(dir.normalize(), distance);
		if (camera === orthographic) orthographic.zoom = 1;
		project();
		orbit.update();
	}
	function project() {
		perspective.aspect = aspect;
		perspective.near = orthographic.near = radius * 0.001;
		perspective.far = orthographic.far = radius * 500;
		const halfHeight = (radius * 1.19) / Math.min(1, aspect);
		orthographic.top = halfHeight;
		orthographic.bottom = -halfHeight;
		orthographic.left = -halfHeight * aspect;
		orthographic.right = halfHeight * aspect;
		camera.updateProjectionMatrix();
	}
	const resize = new ResizeObserver(() => {
		const w = canvas.clientWidth,
			h = canvas.clientHeight;
		if (!w || !h) return;
		renderer.setSize(w, h, false);
		schedule();
		// Keep the apparent size relative to the shorter edge, including a
		// desktop viewport narrowed to phone width. Preserve direction and pan.
		const nextAspect = w / h;
		if (root) {
			const ratio = Math.min(1, aspect) / Math.min(1, nextAspect);
			camera.position.sub(orbit.target).multiplyScalar(ratio).add(orbit.target);
			orbit.update();
		}
		aspect = nextAspect;
		project();
	});
	resize.observe(canvas);
	let id = 0;
	let suspended = false;
	function schedule() {
		if (id || suspended) return;
		id = requestAnimationFrame(() => {
			id = 0;
			orbit.update();
			renderer.render(world, camera);
			// The new scene can reuse the old materials' compiled shader programs.
			if (retiredRoot) {
				clean(retiredRoot);
				retiredRoot = null;
			}
			canvas.dataset.candidate = overlayId;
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
	function updateShadows() {
		renderer.shadowMap.needsUpdate = true;
		schedule();
	}
	orbit.addEventListener("change", schedule);
	tool.addEventListener("change", schedule);
	tool.addEventListener("objectChange", updateShadows);
	schedule();

	function shade() {
		for (const node of nodes.values())
			node.traverse((child) => {
				if (!(child instanceof T.Mesh)) return;
				showSurface(child, textures);
				for (const material of [child.material].flat()) {
					material.wireframe = wire;
					let original = originalMaterials.get(material);
					if (!original) {
						original = {
							opacity: material.opacity,
							transparent: material.transparent,
							depthWrite: material.depthWrite,
						};
						originalMaterials.set(material, original);
					}
					material.opacity = translucent
						? Math.min(original.opacity, 0.42)
						: original.opacity;
					material.transparent = translucent || original.transparent;
					material.depthWrite = !translucent && original.depthWrite;
				}
			});
	}
	return {
		frame,
		studioLighting(enabled: boolean) {
			if (enabled === studio.enabled) return;
			studio.enable(enabled);
			world.background = enabled ? new T.Color(studioBackground) : null;
			if (root && enabled) studio.prepare(root);
			updateShadows();
		},
		framePart() {
			const part = focus && data?.report.parts[focus];
			if (!part) return;
			const extent = Math.max(...part.size, 0.001);
			const dir = camera.position.clone().sub(orbit.target).normalize();
			orbit.target.fromArray(center(part));
			camera.position
				.copy(orbit.target)
				.addScaledVector(dir, (extent * 2.65) / Math.min(1, aspect));
			if (camera === orthographic) orthographic.zoom = (radius * 1.6) / extent;
			project();
			orbit.update();
			schedule();
		},
		textures(enabled: boolean) {
			if (textures === enabled) return;
			textures = enabled;
			shade();
			if (root && studio.enabled) studio.prepare(root);
			configure();
		},
		cancelGesture,
		projection(parallel: boolean) {
			const next = parallel ? orthographic : perspective;
			if (camera === next) return;
			cancelGesture();
			next.position.copy(camera.position);
			next.quaternion.copy(camera.quaternion);
			next.up.copy(camera.up);
			camera = next;
			orbit.object = camera;
			tool.camera = camera;
			project();
			orbit.update();
			schedule();
		},
		measure(on: boolean) {
			if (showDimensions === on) return;
			showDimensions = on;
			configure();
		},
		snap(mm: number | null) {
			tool.setTranslationSnap(mm);
		},
		transparency(on: boolean) {
			if (translucent === on) return;
			translucent = on;
			shade();
			schedule();
		},
		section(z: number | null) {
			renderer.clippingPlanes =
				z === null ? [] : [new T.Plane(new V(0, 0, -1), z)];
			updateShadows();
		},
		context() {
			const view = {
				position: camera.position.toArray() as Vec,
				target: orbit.target.toArray() as Vec,
			};
			if (!data || data.revision !== drawnRevision) return { view };
			const capture = document.createElement("canvas");
			const scale = Math.min(1, 512 / Math.max(canvas.width, canvas.height));
			capture.width = Math.max(1, Math.floor(canvas.width * scale));
			capture.height = Math.max(1, Math.floor(canvas.height * scale));
			const context = capture.getContext("2d");
			if (!context) return { view };
			if (overlay) overlay.visible = false;
			try {
				renderer.render(world, camera);
				context.fillStyle = "#353d4a";
				context.fillRect(0, 0, capture.width, capture.height);
				context.drawImage(canvas, 0, 0, capture.width, capture.height);
				const image = capture.toDataURL("image/jpeg", 0.7);
				return { view, image: image.length <= 120000 ? image : undefined };
			} finally {
				if (overlay) overlay.visible = true;
				schedule();
			}
		},
		async preview(id: string | null, changed: string[]) {
			if (id && overlayId === id) return;
			overlayRequest?.abort();
			overlayRequest = undefined;
			if (overlay) clean(overlay);
			overlay = null;
			overlayId = "";
			schedule();
			if (!id) return;
			const request = new AbortController();
			overlayRequest = request;
			const { scene: model } = await loadGlb(
				`/api/candidates/${id}/files/glb`,
				request.signal,
			);
			if (request.signal.aborted) {
				clean(model);
				return;
			}
			const materials = new Set<T.Material>();
			const meshes: T.Mesh[] = [];
			model.traverse((o) => {
				if (o instanceof T.Mesh) meshes.push(o);
			});
			for (const mesh of meshes) {
				for (const material of [mesh.material].flat()) materials.add(material);
				const name = mesh.userData.name ?? mesh.name;
				mesh.visible = changed.includes(name) || changed.length === 0;
				mesh.material = new T.MeshBasicMaterial({
					color: 0x65ecc3,
					transparent: true,
					opacity: 0.22,
					depthWrite: false,
				});
				mesh.add(
					new T.LineSegments(
						new T.EdgesGeometry(mesh.geometry, 24),
						new T.LineBasicMaterial({ color: 0x8af7cc, depthTest: false }),
					),
				);
			}
			disposeMaterials(materials);
			overlay = model;
			overlayId = id;
			world.add(model);
			schedule();
		},
		enable(on: boolean) {
			if (!on) cancelGesture();
			interactive = on;
			tool.enabled = on && mode !== "select" && held !== null;
		},
		suspend(on: boolean) {
			if (on === suspended) return;
			suspended = on;
			if (on) {
				cancelAnimationFrame(id);
				id = 0;
			} else schedule();
		},
		hide(names: string[]) {
			hidden = new Set(names);
			configure();
			updateShadows();
		},
		grid(on: boolean) {
			if (grid.visible === on) return;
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
			interactive = false;
			tool.enabled = false;
			fetchController?.abort();
			fetchController = new AbortController();
			const { signal } = fetchController;
			const gltf = await loadGlb(`/api/revisions/${next.revision}/glb`, signal);
			const model = gltf.scene;
			if (signal.aborted) {
				clean(model);
				return;
			}
			const first = !root;
			release();
			tool.detach();
			if (retiredRoot) clean(retiredRoot);
			root?.removeFromParent();
			retiredRoot = root;
			nodes.clear();
			edges.clear();
			root = model;
			data = next;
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
					for (const material of [obj.material].flat()) {
						if (material instanceof T.MeshStandardMaterial && material.map) {
							material.map.anisotropy = Math.min(
								8,
								renderer.capabilities.getMaxAnisotropy(),
							);
						}
					}
					if (next.engine === "glb@2") return;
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
			if (bounds.isEmpty()) bounds.set(new V(-12, -12, 0), new V(12, 12, 12));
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
			key.position.copy(aim).addScaledVector(new V(-2, -3, 5), radius);
			key.target.position.copy(aim);
			studio.fit(bounds);
			if (studio.enabled) studio.prepare(model);
			const s = radius * 1.4;
			// Scale the offset with the shadow texel footprint, including on full figures.
			key.shadow.normalBias = (2 * s) / shadowSize;
			key.shadow.bias = -0.000072;
			Object.assign(key.shadow.camera, {
				left: -s,
				right: s,
				bottom: -s,
				top: s,
				near: 0.01,
				far: radius * 12,
			});
			key.shadow.camera.updateProjectionMatrix();
			project();
			orbit.minDistance = radius * 0.06;
			orbit.maxDistance = radius * 100;
			if (
				first ||
				radius / previous > 1.6 ||
				previous / radius > 1.6 ||
				aim.distanceTo(orbit.target) > radius
			)
				frame(
					first
						? data.textures || data.engine === "glb@2"
							? "front"
							: "iso"
						: undefined,
				);
			shade();
			configure();
			updateShadows();
		},
		dispose() {
			fetchController?.abort();
			overlayRequest?.abort();
			if (overlay) clean(overlay);
			cancelGesture();
			orbit.removeEventListener("change", schedule);
			tool.removeEventListener("change", schedule);
			tool.removeEventListener("objectChange", updateShadows);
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
			if (retiredRoot) clean(retiredRoot);
			clean(grid);
			clean(plane);
			clean(dimensions);
			studio.dispose();
			key.shadow.dispose();
			env.dispose();
			renderer.dispose();
		},
	};
}
