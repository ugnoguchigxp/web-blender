import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import probe from "../../../examples/animation/Midnight-r6-probe.controls.json";
import rig from "../../../examples/animation/Midnight-r7.controls.json";
import { parseGlb } from "../glb";
import { clean, fetchGlb } from "../viewport";
import { fingerprint, parseProfile } from "./controls";
import { unpackExample } from "./example";
import { localExample } from "./example.macro" with { type: "macro" };
import { Playback } from "./playback";
import { animationStage } from "./stage";

const example = await localExample();

export type Saved = { projectId: number; revision: number; name: string };
type Asset = {
	player: Playback;
	hash: string;
	name: string;
	saved?: Saved;
	variant?: string;
	mapping?: string;
};

async function readMapping(file: File, hash: string) {
	if (file.size > 1024 * 1024)
		throw Error("対応表は 1 MB 以内の JSON を選んでください。");
	let json: unknown;
	try {
		json = JSON.parse(await file.text());
	} catch {
		throw Error("対応表の JSON を読み込めません。");
	}
	return parseProfile(json, hash);
}

function release(gltf: GLTF, player?: Playback) {
	player?.dispose();
	for (const scene of gltf.scenes) clean(scene);
}

export class Preview {
	asset?: Asset;
	loading = "";
	error = "";
	readonly stage;
	private pending?: AbortController;

	constructor(
		canvas: HTMLCanvasElement,
		private notify: () => void,
	) {
		this.stage = animationStage(canvas, notify);
	}

	update(action: (player: Playback) => void) {
		if (!this.asset || this.loading) return;
		action(this.asset.player);
		this.stage.refresh();
		this.notify();
	}

	private begin(name: string) {
		this.pending?.abort();
		this.pending = new AbortController();
		this.error = "";
		this.loading = name;
		if (this.asset) {
			this.asset.player.playing = false;
			this.asset.player.speech?.pause();
		}
		this.stage.refresh();
		this.notify();
		return this.pending.signal;
	}

	private finish(signal: AbortSignal, error?: unknown) {
		if (signal.aborted) return;
		this.loading = "";
		if (error)
			this.error =
				error instanceof Error ? error.message : "読み込めませんでした。";
		this.notify();
	}

	files(files: File[]) {
		if (!files.length) return;
		const models = files.filter((f) => /\.glb$/i.test(f.name));
		const profiles = files.filter((f) => /\.json$/i.test(f.name));
		if (
			models.length > 1 ||
			profiles.length > 1 ||
			files.length !== models.length + profiles.length
		) {
			this.finish(
				this.begin(""),
				Error("GLB と対応表の JSON はそれぞれ 1 ファイルずつ選んでください。"),
			);
		} else if (models[0]) {
			void this.open(models[0], profiles[0]);
		} else if (profiles[0]) {
			void this.applyMapping(profiles[0]);
		}
	}

	private async applyMapping(file: File) {
		const signal = this.begin(file.name);
		try {
			const asset = this.asset;
			if (!asset) throw Error("先に GLB を開いてください。");
			const mapping = await readMapping(file, asset.hash);
			if (signal.aborted) return;
			asset.player.setProfile(mapping);
			asset.mapping = file.name;
			this.stage.refresh();
			this.finish(signal);
		} catch (e) {
			this.finish(signal, e);
		}
	}

	get availableExample() {
		return this.asset?.saved && this.asset.hash === example?.base
			? example.label
			: undefined;
	}

	async open(source: Saved | File, file?: File, preferExample = false) {
		const signal = this.begin(source.name);
		let gltf: GLTF | undefined;
		let player: Playback | undefined;
		try {
			const saved = "revision" in source ? source : undefined;
			let bytes =
				source instanceof File
					? await source.arrayBuffer()
					: await fetchGlb(`/api/revisions/${source.revision}/glb`, signal);
			if (signal.aborted) return;
			let hash = await fingerprint(bytes);
			let variant: string | undefined;
			if (saved && preferExample && example?.base === hash) {
				try {
					bytes = await unpackExample(bytes, example);
					hash = example.sha256;
					variant = example.label;
				} catch {
					if (signal.aborted) return;
					this.error = "動きの見本を開けないため、保存版を表示します。";
				}
			}
			if (signal.aborted) return;
			gltf = await parseGlb(bytes);
			if (signal.aborted) return;
			player = new Playback(gltf);
			const next: Asset = {
				name: variant && example ? example.name : source.name,
				saved,
				variant,
				hash,
				player,
			};
			const profileExample = [rig, probe].find((p) => p.sha256 === hash);
			try {
				if (file) {
					const profile = await readMapping(file, hash);
					if (signal.aborted) return;
					player.setProfile(profile);
					next.mapping = file.name;
				} else if (profileExample) {
					player.setProfile(parseProfile(profileExample, hash));
					next.mapping = "付属の対応表";
				} else if (gltf.userData.formaControls) {
					// This mapping is stored inside the very GLB being checked.
					player.setProfile(
						parseProfile(
							{ ...gltf.userData.formaControls, sha256: hash },
							hash,
						),
					);
					next.mapping = "GLB 内の対応表";
				}
			} catch (e) {
				if (signal.aborted) return;
				// An invalid sidecar must not prevent playback of a valid GLB.
				this.error =
					e instanceof Error ? e.message : "対応表を適用できません。";
			}
			if (
				player.idle &&
				!document.hidden &&
				!matchMedia("(prefers-reduced-motion: reduce)").matches
			)
				player.setIdle(true);
			this.stage.show(player);
			const previous = this.asset?.player;
			this.asset = next;
			gltf = undefined;
			if (previous) release(previous.gltf, previous);
			this.finish(signal);
		} catch (e) {
			this.finish(signal, e);
		} finally {
			if (gltf) release(gltf, player);
		}
	}

	dispose() {
		this.pending?.abort();
		if (this.asset) release(this.asset.player.gltf, this.asset.player);
		this.stage.dispose();
	}
}
