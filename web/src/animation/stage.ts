import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
	createStudioLighting,
	hasColorMap,
	studioBackground,
} from "../studioLighting";
import type { Playback } from "./playback";
import { vowels } from "./vowels";

export const views = {
	full: "全体",
	upper: "上半身",
	bust: "胸上",
	face: "顔",
};
export type View = keyof typeof views;

export function animationStage(canvas: HTMLCanvasElement, change: () => void) {
	const renderer = new T.WebGLRenderer({
		canvas,
		antialias: true,
		alpha: true,
	});
	renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
	renderer.toneMapping = T.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.1;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.autoUpdate = false;
	renderer.shadowMap.type = T.PCFShadowMap;
	const scene = new T.Scene();
	const camera = new T.OrthographicCamera();
	const orbit = new OrbitControls(camera, canvas);
	orbit.minZoom = 0.04;
	orbit.maxZoom = 100;
	const pmrem = new T.PMREMGenerator(renderer);
	const room = new RoomEnvironment();
	const env = pmrem.fromScene(room, 0.06);
	scene.environment = env.texture;
	scene.environmentIntensity = 0.34;
	room.dispose();
	pmrem.dispose();

	const key = new T.DirectionalLight(0xffeedc, 2.55);
	key.castShadow = true;
	const shadowSize = Math.min(2048, renderer.capabilities.maxTextureSize);
	key.shadow.mapSize.setScalar(shadowSize);
	key.shadow.radius = 2;
	key.shadow.bias = -0.00012;
	const fill = new T.DirectionalLight(0xd4e6ff, 1.05);
	fill.position.set(3.5, 1.2, 2.3);
	const rim = new T.DirectionalLight(0xe2effe, 2.6);
	rim.position.set(-0.5, 2, -2);
	scene.add(
		key,
		key.target,
		fill,
		rim,
		new T.HemisphereLight(0xfdf7ef, 0xc1b2b1, 0.42),
	);

	const studio = createStudioLighting(renderer, scene);
	let current: Playback | undefined;
	let frameId = 0;
	let disposed = false;
	let last: number | undefined;
	const center = new T.Vector3(),
		size = new T.Vector3();
	let span = 1,
		minWidth = 0;
	let anchor: T.Object3D | undefined;
	const anchorLocal = new T.Vector3(),
		focus = new T.Vector3();
	const offset = new T.Vector3(),
		previousOffset = new T.Vector3();
	let follow = 0;
	// Follow the waist's displacement of the focal point. Moving camera and
	// target together preserves the user's orbit, zoom and pan while bending.
	function followPose() {
		if (!anchor) return;
		anchor
			.localToWorld(offset.copy(anchorLocal))
			.sub(focus)
			.multiplyScalar(follow);
		camera.position.sub(previousOffset).add(offset);
		orbit.target.sub(previousOffset).add(offset);
		previousOffset.copy(offset);
	}
	function paint(now: number) {
		frameId = 0;
		if (!current) return;
		const playing = current.playing;
		if (playing) {
			current.advance(Math.max(0, now - (last ?? now)) / 1000);
			last = current.playing ? now : undefined;
			renderer.shadowMap.needsUpdate = true;
		}
		const speech = current.manual ? undefined : current.speech;
		const mouth =
			speech && current.controls.find((c) => c.id === "ParamMouthOpenY");
		const original = mouth?.read();
		const restore: (() => void)[] = [];
		if (mouth && speech) {
			const open = speech.read();
			let adjustment = 0;
			for (const [i, vowel] of vowels.entries()) {
				const control = current.controls.find((c) => c.id === vowel.id);
				if (!control) continue;
				const value = control.read();
				restore.push(() => control.write(value));
				const w = speech.shape[i] ?? 0;
				control.write(w);
				adjustment += w * (1 - vowel.opening);
			}
			mouth.write(open * (1 - adjustment));
			renderer.shadowMap.needsUpdate = true;
		}
		followPose();
		renderer.render(scene, camera);
		// Leave the animation mixer's sampled pose intact for scrubbing.
		if (mouth && original !== undefined) mouth.write(original);
		for (const reset of restore) reset();
		if (playing || speech) change();
		if (current.playing || speech?.active) requestDraw();
	}

	function requestDraw() {
		if (!frameId && !disposed) frameId = requestAnimationFrame(paint);
	}
	function refresh() {
		last = current?.playing ? performance.now() : undefined;
		renderer.shadowMap.needsUpdate = true;
		requestDraw();
	}
	function resize() {
		const w = canvas.clientWidth,
			h = canvas.clientHeight;
		if (!w || !h) return;
		renderer.setSize(w, h, false);
		const aspect = w / h;
		const half = Math.max(span / Math.min(1, aspect), minWidth / aspect) / 2;
		camera.left = -half * aspect;
		camera.right = half * aspect;
		camera.top = half;
		camera.bottom = -half;
		camera.updateProjectionMatrix();
		requestDraw();
	}
	const observer = new ResizeObserver(resize);
	observer.observe(canvas);
	orbit.addEventListener("change", requestDraw);
	function frame(view: View) {
		previousOffset.set(0, 0, 0);
		follow = view === "full" ? 0.42 : view === "upper" ? 0.63 : 1;
		const focus = current?.profile?.focus;
		const target = orbit.target.copy(center);
		const extent = Math.max(size.x, size.y, size.z);
		span = extent * 1.17;
		// Use the same portrait crop for the bust and the full figure.
		const height = Math.min(size.y, current?.profile?.portraitHeight ?? size.y);
		minWidth = view === "upper" ? height * 1.02 : 0;
		if (view === "upper") {
			span = height * 0.81;
			target.y += size.y * 0.5 - height * 0.355;
		} else if (view !== "full" && focus) {
			target.fromArray(focus);
			if (view === "bust") target.y -= height * 0.055;
			span = height * (view === "face" ? 0.215 : 0.39);
		}
		camera.zoom = 1;
		camera.near = extent * 0.001;
		camera.far = extent * 12;
		camera.position
			.set(view === "full" ? 0 : 0.4, view === "full" ? 0 : 0.12, 3)
			.multiplyScalar(extent)
			.add(target);
		resize();
		orbit.update();
	}
	return {
		refresh,
		frame,
		show(player: Playback, referenceBounds?: T.Box3) {
			const model = player.gltf.scene;
			model.updateMatrixWorld(true);
			const bounds = referenceBounds ?? new T.Box3().setFromObject(model);
			const extent = bounds.getSize(new T.Vector3()).length();
			if (!extent || !Number.isFinite(extent))
				throw Error("表示できる形状がありません。別の GLB を選んでください。");
			const textured = hasColorMap(model);
			studio.enable(textured);
			scene.background = textured ? new T.Color(studioBackground) : null;
			if (textured) {
				studio.fit(bounds);
				studio.prepare(model);
			}
			bounds.getCenter(center);
			bounds.getSize(size);
			model.traverse((o) => {
				if (o instanceof T.Mesh) {
					o.castShadow = true;
					o.receiveShadow = true;
					// A hand can enter a close-up from well outside its rest bounds.
					if (o instanceof T.SkinnedMesh) o.frustumCulled = false;
				}
			});
			key.position
				.set(-2, 3.2, 4.4)
				.normalize()
				.multiplyScalar(extent * 2)
				.add(center);
			key.target.position.copy(center);
			const shadow = key.shadow.camera;
			shadow.left = shadow.bottom = -extent * 0.6;
			shadow.right = shadow.top = extent * 0.6;
			shadow.near = extent;
			shadow.far = extent * 3;
			shadow.updateProjectionMatrix();
			key.shadow.normalBias = (shadow.right - shadow.left) / shadowSize;
			current?.gltf.scene.removeFromParent();
			current = player;
			scene.add(model);
			const profile = player.profile;
			anchor =
				profile?.focus && profile.follow
					? model.getObjectByName(profile.follow)
					: undefined;
			if (anchor && profile?.focus) {
				focus.fromArray(profile.focus);
				anchor.worldToLocal(anchorLocal.copy(focus));
			}
			// When the portrait is only a crop, show the complete model first.
			if (profile?.portraitHeight && size.y > profile.portraitHeight)
				frame("full");
			else if (player.controls.some((c) => c.id === "ElbowR")) frame("upper");
			else frame(profile?.focus ? "bust" : "full");
			refresh();
			return bounds;
		},
		dispose() {
			disposed = true;
			observer.disconnect();
			cancelAnimationFrame(frameId);
			orbit.removeEventListener("change", requestDraw);
			orbit.dispose();
			studio.dispose();
			key.shadow.dispose();
			env.dispose();
			renderer.dispose();
			renderer.forceContextLoss();
		},
	};
}
