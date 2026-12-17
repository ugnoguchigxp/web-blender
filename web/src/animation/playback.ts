import * as T from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { controlRig, type Profile } from "./controls";
import type { voiceTrack } from "./speech";

type Motion = NonNullable<Profile["motions"]>[number] & { index: number };

// Freeze the visible pose rather than the previous clip's unblended values.
// This also covers a second cue during a transition or a manually posed face.
function freezePose(root: T.Object3D, clips: T.AnimationClip[]) {
	const tracks = new Map<string, T.KeyframeTrack>();
	for (const clip of clips)
		for (const track of clip.tracks) {
			if (tracks.has(track.name)) continue;
			const { nodeName, propertyName } = T.PropertyBinding.parseTrackName(
				track.name,
			);
			const node = T.PropertyBinding.findNode(root, nodeName);
			if (!(node instanceof T.Object3D)) continue;
			if (propertyName === "quaternion")
				tracks.set(
					track.name,
					new T.QuaternionKeyframeTrack(
						track.name,
						[0],
						node.quaternion.toArray(),
					),
				);
			else if (propertyName === "position" || propertyName === "scale")
				tracks.set(
					track.name,
					new T.VectorKeyframeTrack(
						track.name,
						[0],
						node[propertyName].toArray(),
					),
				);
			else if (
				propertyName === "morphTargetInfluences" &&
				node instanceof T.Mesh &&
				node.morphTargetInfluences
			)
				tracks.set(
					track.name,
					new T.NumberKeyframeTrack(
						track.name,
						[0],
						node.morphTargetInfluences,
					),
				);
		}
	return new T.AnimationClip("transition", 1, [...tracks.values()]);
}

// All time changes, including playback, evaluate an absolute sample. A paused
// action keeps the final key frame at duration instead of wrapping to zero.
export class Playback {
	private readonly mixer: T.AnimationMixer;
	private readonly rig;
	private action?: T.AnimationAction;
	private body?: T.AnimationAction;
	private split = new Map<
		T.AnimationClip,
		{ face: T.AnimationClip; body: T.AnimationClip }
	>();
	private gestureStrength = 1;
	private fadeSeconds = 0.5;
	private offset?: T.AnimationAction;
	private transition?: T.AnimationAction;
	motions: Motion[] = [];
	private expressionStrength = 1;
	private idleStrength = 1;
	private restore?: () => void;
	readonly clips;
	controls;
	profile?: Profile;
	index = 0;
	time = 0;
	speed = 1;
	fps = 24;
	loop = false;
	playing = false;
	autoIdle = false;
	speech?: ReturnType<typeof voiceTrack>;

	constructor(readonly gltf: GLTF) {
		this.mixer = new T.AnimationMixer(gltf.scene);
		this.rig = controlRig(gltf);
		this.controls = this.rig.raw;
		this.clips = gltf.animations.filter(
			(c) => c.duration > 0 && Number.isFinite(c.duration) && c.tracks.length,
		);
		this.select(0);
	}

	get duration() {
		return this.clips[this.index]?.duration ?? 0;
	}
	get manual() {
		return !!this.restore;
	}

	select(index: number) {
		this.finishTransition();
		this.resetPose();
		this.restore = undefined;
		this.mixer.stopAllAction();
		this.index = index;
		this.speed = 1;
		this.loop = false;
		const clip = this.clips[index];
		this.startLayers(clip);
		this.seek(0);
		if (!clip && this.controls.length) this.setManual(true);
	}

	private startLayers(clip?: T.AnimationClip) {
		const parts = clip && this.split.get(clip);
		const start = (c?: T.AnimationClip) => {
			if (!c) return;
			const action = this.mixer
				.clipAction(c)
				.reset()
				.setLoop(T.LoopOnce, 1)
				.play();
			action.paused = true;
			return action;
		};
		this.action = start(parts?.face ?? clip);
		this.body = start(parts?.body);
	}
	private separate(profile: Profile) {
		const split = new Map<
			T.AnimationClip,
			{ face: T.AnimationClip; body: T.AnimationClip }
		>();
		if (!profile.expressionNodes) return split;
		const indices = new Set(profile.expressionNodes);
		const faceNames = new Set<string>();
		this.gltf.scene.traverse((node) => {
			const id = this.gltf.parser.associations.get(node)?.nodes;
			if (id !== undefined && indices.delete(id))
				faceNames.add(node.name || node.uuid);
		});
		if (indices.size) throw Error("表情のノードが一致しません。");
		for (const clip of this.clips) {
			const face: T.KeyframeTrack[] = [],
				body: T.KeyframeTrack[] = [];
			for (const track of clip.tracks) {
				const { nodeName } = T.PropertyBinding.parseTrackName(track.name);
				(faceNames.has(nodeName) ? face : body).push(track);
			}
			if (face.length && body.length)
				split.set(clip, {
					face: new T.AnimationClip(`${clip.name}-face`, clip.duration, face),
					body: new T.AnimationClip(`${clip.name}-body`, clip.duration, body),
				});
		}
		return split;
	}
	setProfile(profile: Profile) {
		const next = this.rig.map(profile);
		const motions = (profile.motions ?? []).map((motion) => {
			const index = this.clips.findIndex((clip) => clip.name === motion.clip);
			if (index < 0)
				throw Error(`「${motion.label}」のクリップが見つかりません。`);
			return { ...motion, index };
		});
		if (new Set(motions.map((m) => m.index)).size !== motions.length)
			throw Error("表情のクリップが重複しています。");
		const split = this.separate(profile);
		this.setManual(false);
		this.finishTransition();
		this.mixer.stopAllAction();
		for (const pair of this.split.values()) {
			this.mixer.uncacheClip(pair.face);
			this.mixer.uncacheClip(pair.body);
		}
		this.split = split;
		this.startLayers(this.clips[this.index]);
		this.controls = next;
		this.profile = profile;
		this.motions = motions;
		if (!this.idle) this.autoIdle = false;
		this.sample(this.time);
		if (!this.duration) this.setManual(true);
	}

	get motion() {
		return this.motions.find((m) => m.index === this.index);
	}

	get idle() {
		return this.motions.find(
			(m) => m.group === "motion" && m.key === "neutral",
		);
	}

	setIdle(enabled: boolean, immediate = true) {
		const idle = this.idle;
		if (!idle) return;
		this.autoIdle = enabled;
		if (!immediate && this.index !== idle.index) return;
		this.loop = false;
		if (enabled) this.trigger(idle.index);
		else {
			this.speech?.pause();
			this.select(idle.index);
		}
	}

	trigger(index: number) {
		const next = this.clips[index],
			previous = this.clips[this.index];
		if (!next || !previous) return;
		const clips = [previous, next];
		if (this.transition) clips.push(this.transition.getClip());
		const pose = freezePose(this.gltf.scene, clips);
		const fromIdle = !!this.idle && this.motion === this.idle;
		const { loop, speed } = this;
		this.select(index);
		this.loop = loop;
		this.speed = speed;
		// Keep the incoming trajectory at authored speed. Fade only the
		// difference from idle, rather than multiplying its initial acceleration.
		if (fromIdle && this.body) {
			const names = new Set(this.body.getClip().tracks.map((t) => t.name));
			const offset = new T.AnimationClip(
				"idle offset",
				1,
				pose.tracks.filter((t) => names.has(t.name)),
			);
			pose.tracks = pose.tracks.filter((t) => !names.has(t.name));
			const reference = freezePose(this.gltf.scene, [offset]);
			T.AnimationUtils.makeClipAdditive(offset, 0, reference);
			this.offset = this.mixer.clipAction(offset).play();
			this.offset.paused = true;
		}
		this.transition = this.mixer.clipAction(pose).play();
		this.transition.paused = true;
		this.sample(0);
		this.playing = true;
	}

	get intensity() {
		if (!this.motion) return 1;
		return this.motion === this.idle
			? this.idleStrength
			: this.expressionStrength;
	}

	setIntensity(value: number) {
		if (!Number.isFinite(value) || this.manual || !this.motion) return;
		const strength = T.MathUtils.clamp(value, 0, 1);
		if (this.motion === this.idle) this.idleStrength = strength;
		else this.expressionStrength = strength;
		this.sample(this.time);
	}

	get hasGesture() {
		return !!this.body && !!this.motion && this.motion !== this.idle;
	}
	get gesture() {
		return this.gestureStrength;
	}
	setGesture(value: number) {
		if (!this.hasGesture || !Number.isFinite(value) || this.manual) return;
		this.gestureStrength = T.MathUtils.clamp(value, 0, 1);
		this.sample(this.time);
	}
	get transitionSeconds() {
		return this.fadeSeconds;
	}
	setTransitionSeconds(seconds: number) {
		if (!Number.isFinite(seconds)) return;
		this.fadeSeconds = T.MathUtils.clamp(seconds, 0, 1);
	}
	private finishTransition() {
		if (this.offset) {
			this.offset.stop();
			this.mixer.uncacheClip(this.offset.getClip());
			this.offset = undefined;
		}
		if (!this.transition) return;
		this.transition.stop();
		this.mixer.uncacheClip(this.transition.getClip());
		this.transition = undefined;
	}

	private sample(time: number) {
		this.time = T.MathUtils.clamp(time, 0, this.duration);
		if (!this.action) return;
		const fade = Math.min(this.fadeSeconds, this.duration);
		if (this.time >= fade) this.finishTransition();
		const weight = this.transition
			? (1 - Math.cos((Math.PI * this.time) / fade)) / 2
			: 1;
		this.transition?.setEffectiveWeight(1 - weight);
		this.offset?.setEffectiveWeight(1 - weight);
		if (this.body) {
			const strength = this.hasGesture ? this.gestureStrength : this.intensity;
			this.body.setEffectiveWeight((this.offset ? 1 : weight) * strength);
			this.body.time = this.time;
		}
		this.action.setEffectiveWeight(weight * this.intensity);
		this.action.time = this.time;
		this.mixer.update(0);
	}

	seek(time: number) {
		if (this.manual || !Number.isFinite(time)) return;
		this.playing = false;
		this.finishTransition();
		this.sample(time);
	}

	toggle() {
		if (!this.duration || this.manual) return;
		if (this.time >= this.duration) this.sample(0);
		this.playing = !this.playing;
	}

	advance(seconds: number) {
		if (!this.playing) return;
		const next = this.time + seconds * this.speed;
		const idle = this.autoIdle && this.motion && this.idle;
		if (idle && !this.loop && next >= this.duration) {
			const remainder = next - this.duration;
			if (idle.index !== this.index) {
				this.sample(this.duration);
				this.trigger(idle.index);
			}
			this.sample(remainder % this.duration);
			return;
		}
		if (!this.loop && next >= this.duration) this.playing = false;
		this.sample(this.loop ? next % this.duration : next);
	}

	setManual(enabled: boolean) {
		this.playing = false;
		if (enabled === this.manual) return;
		if (!enabled) {
			this.resetPose();
			this.restore = undefined;
			this.sample(this.time);
			return;
		}
		if (!this.controls.length) return;
		// Save the sampled pose, including unkeyed targets and different weights
		// driven by a single control. Never apply a guessed inverse transform.
		const saved: (() => void)[] = [];
		this.gltf.scene.traverse((o) => {
			const q = o.quaternion.clone();
			saved.push(() => o.quaternion.copy(q));
			if (o instanceof T.Mesh && o.morphTargetInfluences) {
				const weights = o.morphTargetInfluences;
				const snapshot = weights.slice();
				saved.push(() => {
					for (const [i, v] of snapshot.entries()) weights[i] = v;
				});
			}
		});
		this.restore = () => {
			for (const reset of saved) reset();
		};
	}

	resetPose() {
		this.restore?.();
	}

	dispose() {
		this.playing = false;
		this.finishTransition();
		this.mixer.stopAllAction();
		this.mixer.uncacheRoot(this.gltf.scene);
	}
}
