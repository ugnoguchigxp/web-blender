import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { SaxesParser } from "saxes";
import { Quaternion, Vector3 } from "three";
import type { PrintPose } from "../../../shared/schemas/print";
import type { Vec } from "../../../shared/schemas/scene";
import { StudioError } from "../scene/document";
import { meshes } from "../scene/mesh";

export type Solid = { name: string; points: Vec[]; faces: Vec[] };
export const sha = (data: string | Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(data).digest("hex");
const entry = "3D/3dmodel.model";
const limit = 16 * 1024 * 1024;
function invalid(): never {
	throw new StudioError("印刷用メッシュと保存した形状を照合できません");
}
export function vertex(part: Solid, i: number) {
	return part.points[i] ?? invalid();
}
export function corners(part: Solid, [i, j, k]: Vec): [Vec, Vec, Vec] {
	return [vertex(part, i), vertex(part, j), vertex(part, k)];
}
export function transform(
	point: Vec,
	pose: Pick<PrintPose, "rotation" | "translationMm">,
): Vec {
	return new Vector3(...point)
		.applyQuaternion(new Quaternion(...pose.rotation).normalize())
		.add(new Vector3(...pose.translationMm))
		.toArray();
}
export function designPoint(
	point: Vec,
	pose: Pick<PrintPose, "rotation" | "translationMm">,
): Vec {
	return new Vector3(...point)
		.sub(new Vector3(...pose.translationMm))
		.applyQuaternion(new Quaternion(...pose.rotation).normalize().invert())
		.toArray();
}
// Only accept the embedded, untransformed mesh subset produced by the pinned Sculta engine.
export function read3mf(data: Uint8Array) {
	if (!data.length || data.byteLength > limit) invalid();
	let seen = 0;
	let entries = 0;
	const zip = unzipSync(data, {
		filter(item) {
			if (++entries > 64) invalid();
			if (item.name !== entry) return false;
			if (++seen > 1 || item.originalSize > 32 * 1024 * 1024) invalid();
			return true;
		},
	});
	const model = zip[entry];
	if (!model || model.length > 32 * 1024 * 1024) invalid();
	const xml = new SaxesParser();
	const parts = new Map<string, Solid>(),
		ids = new Set<string>();
	let part: Solid | undefined;
	let millimeters = false;
	xml.on("doctype", invalid);
	xml.on("opentag", ({ name, attributes: a }) => {
		switch (name) {
			case "model":
				millimeters = a.unit === "millimeter";
				break;
			case "object": {
				const n = a.name,
					id = a.id;
				if (
					!n ||
					!/^[a-zA-Z]\w{0,63}$/.test(n) ||
					part ||
					parts.has(n) ||
					!id ||
					ids.has(id) ||
					parts.size >= 256
				)
					invalid();
				part = { name: n, points: [], faces: [] };
				ids.add(id);
				parts.set(n, part);
				break;
			}
			case "vertex": {
				const p: Vec = [Number(a.x), Number(a.y), Number(a.z)];
				if (!part || !p.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6))
					invalid();
				part.points.push(p);
				break;
			}
			case "triangle": {
				const t: Vec = [Number(a.v1), Number(a.v2), Number(a.v3)];
				if (
					!part ||
					!t.every(
						(i) =>
							Number.isSafeInteger(i) &&
							i >= 0 &&
							i < (part?.points.length ?? 0),
					)
				)
					invalid();
				part.faces.push(t);
				break;
			}
			case "component":
				invalid();
				break;
			case "item":
				if (a.transform !== undefined || !a.objectid || !ids.delete(a.objectid))
					invalid();
				break;
		}
	});
	xml.on("closetag", (t) => {
		if (t.name === "object") {
			if (!part?.faces.length) invalid();
			part = undefined;
		}
	});
	xml.write(strFromU8(model)).close();
	if (!millimeters || ids.size || !parts.size) invalid();
	return parts;
}

// Match every oriented triangle once, independent of vertex indexing and UV seams.
function matcher(part: Solid, tolerance: number) {
	const bins = new Map<number, number[]>();
	const bin = ([x, y, z]: Vec) =>
		Math.floor((x + 2 * y + 3 * z) / (6 * tolerance));
	for (const [i, point] of part.points.entries()) {
		const k = bin(point);
		const b = bins.get(k) ?? [];
		b.push(i);
		bins.set(k, b);
	}
	const index = (p: Vec) => {
		let match = -1,
			dist = Infinity;
		for (let b = bin(p) - 1; b <= bin(p) + 1; b++)
			for (const i of bins.get(b) ?? []) {
				const v = vertex(part, i);
				const d = Math.max(
					Math.abs(v[0] - p[0]),
					Math.abs(v[1] - p[1]),
					Math.abs(v[2] - p[2]),
				);
				if (d <= tolerance && d < dist) {
					match = i;
					dist = d;
				}
			}
		return match >= 0 ? match : invalid();
	};
	const key = (a: number, b: number, c: number) =>
		a < b && a < c
			? `${a},${b},${c}`
			: b < c
				? `${b},${c},${a}`
				: `${c},${a},${b}`;
	const faces = new Set(part.faces.map((f) => key(...f)));
	if (faces.size !== part.faces.length) invalid();
	return {
		match(a: Vec, b: Vec, c: Vec) {
			if (!faces.delete(key(index(a), index(b), index(c)))) invalid();
		},
		finish() {
			if (faces.size) invalid();
		},
	};
}
export function verifiedGeometry(
	glb: Uint8Array,
	source3mf: Uint8Array,
	tolerance = 0.001,
) {
	const parts = read3mf(source3mf);
	const checks = new Map(
		[...parts].map(([name, part]) => [
			name,
			matcher(part, Math.max(1e-9, Math.min(tolerance, 0.001))),
		]),
	);
	const loaded = meshes(glb, (name, pos, idx) => {
		const check = checks.get(name) ?? invalid();
		const point = (i: number) =>
			new Vector3().fromArray(pos, (idx[i] ?? invalid()) * 3).toArray();
		for (let i = 0; i < idx.length; i += 3)
			check.match(point(i), point(i + 1), point(i + 2));
	});
	if (loaded.size !== checks.size) invalid();
	for (const check of checks.values()) check.finish();
	return [...parts.values()];
}
const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';
function write3mf(part: Solid) {
	const vertices = part.points
		.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
		.join("");
	const faces = part.faces
		.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`)
		.join("");
	const zip = zipSync(
		{
			"[Content_Types].xml": strToU8(
				xmlHeader +
					'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
			),
			"_rels/.rels": strToU8(
				xmlHeader +
					'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
			),
			[entry]: strToU8(
				xmlHeader +
					`<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" name="${part.name}" type="model"><mesh><vertices>${vertices}</vertices><triangles>${faces}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`,
			),
		},
		{ mtime: new Date(2000, 0, 1), level: 6 },
	);
	const restored = read3mf(zip).get(part.name) ?? invalid();
	const check = matcher(part, 0.000001);
	for (const f of restored.faces) check.match(...corners(restored, f));
	check.finish();
	return Buffer.from(zip);
}
function writeStl(part: Solid, tolerance: number) {
	const size = 84 + part.faces.length * 50;
	if (size > limit) invalid();
	const data = Buffer.alloc(size);
	data.write("Web Blender mm");
	data.writeUInt32LE(part.faces.length, 80);
	let offset = 84;
	for (const f of part.faces) {
		const [a, b, c] = corners(part, f);
		const n = new Vector3(...b)
			.sub(new Vector3(...a))
			.cross(new Vector3(...c).sub(new Vector3(...a)))
			.normalize();
		if (n.lengthSq() === 0) invalid();
		for (const value of [...n.toArray(), ...a, ...b, ...c]) {
			data.writeFloatLE(value, offset);
			offset += 4;
		}
		offset += 2;
	}
	const point = (i: number): Vec => [
		data.readFloatLE(i),
		data.readFloatLE(i + 4),
		data.readFloatLE(i + 8),
	];
	const check = matcher(part, tolerance);
	for (let i = 96; i < data.length; i += 50)
		check.match(point(i), point(i + 12), point(i + 24));
	check.finish();
	return data;
}
export function printBytes(solid: Solid, pose: PrintPose, tolerance = 0.001) {
	const part = {
		...solid,
		points: solid.points.map(
			(p) => transform(p, pose).map((n) => (Math.abs(n) < 1e-8 ? 0 : n)) as Vec,
		),
	};
	if (part.points.some((p) => p[2] < 0) || !part.points.some((p) => p[2] === 0))
		invalid();
	return {
		"3mf": write3mf(part),
		stl: writeStl(part, Math.max(1e-9, tolerance)),
	};
}
