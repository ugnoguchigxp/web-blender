import { writeFile } from "node:fs/promises";
import { loadSculta } from "sculta-3d";
import { sourceText } from "../../../shared/schemas/scene";
import { modify } from "./document";
import { diagnosticLimit, type EngineJob } from "./engine-process";
import { measureSections, queries } from "./measurements";
import { meshes } from "./mesh";

function emptyGlb() {
	const json = Buffer.from(
		JSON.stringify({
			asset: { version: "2.0" },
			scene: 0,
			scenes: [{ nodes: [] }],
			nodes: [],
		}),
	);
	const length = Math.ceil(json.length / 4) * 4;
	const bytes = Buffer.alloc(20 + length, 0x20);
	bytes.write("glTF", 0, "ascii");
	bytes.writeUInt32LE(2, 4);
	bytes.writeUInt32LE(bytes.length, 8);
	bytes.writeUInt32LE(length, 12);
	bytes.write("JSON", 16, "ascii");
	json.copy(bytes, 20);
	return bytes;
}

// Transparent 1x1 PNG for the empty scene.
const emptyPng = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=",
	"base64",
);

const engine = loadSculta();
async function run(input: EngineJob) {
	const { glb, png } = input;
	const session = (await engine).createSession();
	try {
		session.setUnit("mm");
		let source = input.source;
		let observed = session.eval(source, { strict: true });
		let label: string | undefined;
		let focus: string | undefined;
		const executionQueries = queries(observed.text);
		const warnings = [...observed.warnings];

		for (const step of input.steps) {
			if (!observed.ok) throw new Error(observed.text);
			if (step.type === "rotate" && step.pivot === "bottom") {
				const mesh = meshes(session.exportSceneBytes("glb")).get(step.part);
				const part = observed.parts[step.part];
				if (mesh && part)
					Object.assign(part, { bottomCenter: mesh.bottomCenter });
			}
			const next = modify(source, observed.parts, step);
			sourceText.parse(next.source);
			const command = next.source.slice(source.trimEnd().length);
			observed = session.eval(command, { strict: true });
			executionQueries.push(...queries(observed.text));
			warnings.push(...observed.warnings);
			source = next.source;
			label = next.label;
			focus = next.focus;
		}
		if (!observed.ok) throw new Error(observed.text);

		const lint = session.lint();
		const empty =
			Object.keys(observed.parts).length === 0 &&
			!/\binsts=[1-9]/.test(observed.text.split("\n")[0] ?? "");
		if (empty && !input.allowEmpty)
			throw new Error("名前の付いた部品が必要です");
		if (input.exportFile) {
			if (empty) throw new Error("形状がありません");
			await writeFile(
				input.exportFile.path,
				session.exportSceneBytes(input.exportFile.format),
			);
			return { ok: true };
		}
		const glbBytes = empty ? emptyGlb() : session.exportSceneBytes("glb");
		const pngBytes = empty
			? emptyPng
			: session.exportScenePngBytes(768, "quad");
		await Promise.all([writeFile(glb, glbBytes), writeFile(png, pngBytes)]);
		const sections = measureSections(
			session,
			observed.parts,
			executionQueries,
			input.requested,
		);
		return {
			...observed,
			source,
			label,
			focus,
			lint,
			sections,
			executionQueries,
			warnings: [...new Set(warnings)],
		};
	} finally {
		session.free();
	}
}

process.on("disconnect", () => process.exit(0));
process.on("message", async (job: EngineJob) => {
	let text: string;
	try {
		text = JSON.stringify(await run(job));
		if (Buffer.byteLength(text) > diagnosticLimit)
			throw new Error("エンジンの診断出力が上限を超えました");
	} catch (e) {
		text = JSON.stringify({
			ok: false,
			error: String(e instanceof Error ? e.message : e).slice(0, 500),
		});
	}
	process.send?.(text);
});
