import { Box3, Vector3 } from "three";
import { type Part, partRef, type Report } from "../../../shared/schemas/scene";
import { StudioError } from "./document";
import { meshes } from "./mesh";

export const animatedEngine = "glb@2";
const digest = (data: string | Buffer) =>
	new Bun.CryptoHasher("sha256").update(data).digest("hex");

// The editor measures the indexed geometry in bind pose. Weld only coincident
// positions for topology counts: UVs and material splits duplicate vertices.
class Surface {
	private readonly box = new Box3();
	private readonly vertices = new Map<string, number>();
	private readonly parents: number[] = [];
	private readonly edges = new Map<number, number>();
	private volume = 0;
	private area = 0;
	private count = 0;
	private root(i: number) {
		let p = this.parents[i] ?? i;
		while (p !== i) {
			this.parents[i] = this.parents[p] ?? p;
			i = p;
			p = this.parents[i] ?? i;
		}
		return i;
	}
	add(xyz: Float64Array, index: Uint32Array) {
		const p = new Vector3(),
			q = new Vector3(),
			r = new Vector3(),
			cross = new Vector3();
		const ids: number[] = [];
		for (let i = 0; i < xyz.length; i += 3) {
			p.fromArray(xyz, i);
			this.box.expandByPoint(p);
			const key = p.toArray().join(",");
			let id = this.vertices.get(key);
			if (id === undefined) {
				id = this.parents.length;
				this.vertices.set(key, id);
				this.parents.push(id);
			}
			ids.push(id);
		}
		const edge = (a: number, b: number) => {
			const key = Math.min(a, b) * 0x100000000 + Math.max(a, b);
			this.edges.set(key, (this.edges.get(key) ?? 0) + 1);
			this.parents[this.root(b)] = this.root(a);
		};
		for (let i = 0; i < index.length; i += 3) {
			const a = index[i] ?? 0,
				b = index[i + 1] ?? 0,
				c = index[i + 2] ?? 0;
			const x = ids[a] ?? 0,
				y = ids[b] ?? 0,
				z = ids[c] ?? 0;
			edge(x, y);
			edge(y, z);
			edge(z, x);
			p.fromArray(xyz, 3 * a);
			q.fromArray(xyz, 3 * b);
			r.fromArray(xyz, 3 * c);
			cross.crossVectors(q.sub(p), r.sub(p));
			this.volume += p.dot(cross) / 6;
			this.area += cross.length() / 2;
			this.count++;
		}
	}
	part(): Part {
		const edges = [...this.edges.values()];
		const boundary = edges.filter((n) => n === 1).length;
		const nonManifold = edges.filter((n) => n > 2).length;
		const closed = !boundary && !nonManifold;
		return {
			bbox_min: this.box.min.toArray(),
			bbox_max: this.box.max.toArray(),
			size: this.box.getSize(new Vector3()).toArray(),
			tris: this.count,
			watertight: closed,
			volume: closed ? Math.abs(this.volume) : 0,
			surface_area: this.area,
			components: new Set(this.parents.map((_, i) => this.root(i))).size,
			boundary_edges: boundary,
			non_manifold_edges: nonManifold,
		};
	}
}

// Local CLI only. Never accept a server-side path or run the GLB as a Forma recipe.
export function animatedSnapshot(
	glb: Buffer<ArrayBuffer>,
	png: Buffer<ArrayBuffer>,
) {
	if (
		glb.length < 28 ||
		glb.length > 128 * 1024 * 1024 ||
		glb.readUInt32LE(0) !== 0x46546c67 ||
		glb.readUInt32LE(4) !== 2 ||
		glb.readUInt32LE(8) !== glb.length ||
		glb.readUInt32LE(16) !== 0x4e4f534a
	)
		throw new StudioError("GLB 2.0 を指定してください");
	if (
		png.length > 8 * 1024 * 1024 ||
		png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
	)
		throw new StudioError("四面図の PNG を指定してください");
	const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
	if (
		!json.animations?.length ||
		[...json.buffers, ...(json.images ?? [])].some((o) => o.uri !== undefined)
	)
		throw new StudioError("画像とアニメーションを内蔵した GLB が必要です");
	const surfaces = new Map<string, Surface>();
	const partMeshes = meshes(glb, (name, positions, indices) => {
		if (
			!partRef.safeParse(name).success ||
			Object.hasOwn(Object.prototype, name)
		)
			throw new StudioError("部品名には英数字と下線を使用してください");
		const part = surfaces.get(name) ?? new Surface();
		part.add(positions, indices);
		surfaces.set(name, part);
	});
	if (!partMeshes.size) throw new StudioError("メッシュがありません");
	const parts: Report["parts"] = {};
	for (const [name, surface] of surfaces)
		parts[name] = {
			...surface.part(),
			bottomCenter: partMeshes.get(name)?.bottomCenter,
		};
	const report: Report = {
		parts,
		checks: [],
		warnings: ["GLB の寸法は変形前の形状を基準とします。"],
		findings: [],
		queries: [],
		contacts: [],
		isolated: [],
	};
	const source = `# GLB 2.0 / SHA-256 ${digest(glb)}\n`;
	return {
		engine: animatedEngine,
		source,
		sourceHash: digest(source),
		glb,
		png,
		report,
		partMeshes,
		label: undefined,
		focus: undefined,
	};
}
