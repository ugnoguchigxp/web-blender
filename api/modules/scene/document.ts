import {
	type Change,
	center,
	type Part,
	rotationPoint,
	type Vec,
} from "../../../shared/schemas/scene";

export const emptySource = 'units("mm")\n';

export class StudioError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 | 409 | 422 | 503 = 422,
		readonly detail?: unknown,
	) {
		super(message);
	}
}

// Only standalone numeric assignments are editable as parameters. Arbitrary
// expressions and repeated assignments stay in the source editor.
const scalar =
	/^(\s*[a-zA-Z]\w{0,63}\s*=\s*)(-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(\s*(?:#[^\r\n]*)?\r?)$/;

function codeOnLine(line: string) {
	return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*/g, " ");
}

function identifiersIn(source: string) {
	return new Set(
		source.split("\n").flatMap((line) => codeOnLine(line).match(/\w+/g) ?? []),
	);
}
function scalarLines(source: string) {
	const lines = source.split("\n");
	const assignments = new Map<string, number | null>();
	let depth = 0;
	lines.forEach((line, i) => {
		// Ignore keywords inside calls, tuples, and lists. A second assignment
		// after a semicolon still disqualifies an otherwise editable parameter.
		const code = codeOnLine(line);
		for (const statement of code.split(";")) {
			if (depth === 0) {
				const name = /^\s*([a-zA-Z]\w*)\s*=/.exec(statement)?.[1];
				if (name) assignments.set(name, assignments.has(name) ? null : i);
			}
			for (const char of statement) {
				if (char === "(" || char === "[") depth++;
				if (char === ")" || char === "]") depth--;
			}
		}
	});
	const result = new Map<
		string,
		{ index: number; value: number; prefix: string; trailing: string }
	>();
	for (const [key, index] of assignments) {
		if (index === null) continue;
		const match = scalar.exec(lines[index] ?? "");
		if (match && Number.isFinite(Number(match[2])))
			result.set(key, {
				index,
				value: Number(match[2]),
				prefix: match[1] ?? "",
				trailing: match[3] ?? "",
			});
	}
	return result;
}
export function parameters(source: string) {
	return Object.fromEntries(
		[...scalarLines(source)].map(([key, item]) => [key, item.value]),
	);
}

function coords(v: number[]) {
	return v.map((n) => Number(n.toPrecision(12))).join(", ");
}
export function modify(
	source: string,
	parts: Record<string, Part>,
	op: Exclude<
		Change,
		{
			type:
				| "batch"
				| "texture"
				| "updateStep"
				| "restore"
				| "constraints"
				| "pivot"
				| "new"
				| "createProject"
				| "openProject"
				| "reorder"
				| "undo"
				| "redo";
		}
	>,
) {
	const append = (line: string, label: string, focus?: string) => ({
		source: `${source.trimEnd()}\n${line}\n`,
		label,
		focus,
	});
	switch (op.type) {
		case "replace":
			return { source: op.source, label: "スクリプトを更新", focus: undefined };
		case "params": {
			const lines = source.split("\n");
			const refs = scalarLines(source);
			for (const [key, value] of Object.entries(op.values)) {
				const row = refs.get(key);
				if (!row) throw new StudioError(`変更できないパラメータ: ${key}`);
				lines[row.index] = `${row.prefix}${value}${row.trailing}`;
			}
			return {
				source: lines.join("\n"),
				label: Object.entries(op.values)
					.map(([k, v]) => `${k} → ${v}`)
					.join(", "),
				focus: undefined,
			};
		}
		case "add": {
			const identifiers = identifiersIn(source);
			let n = 1;
			while (identifiers.has(op.shape + n)) n++;
			const name = op.name ?? `${op.shape}${n}`;
			if (identifiers.has(name))
				throw new StudioError(`既に使われている名前です: ${name}`);
			const size = op.sizeMm ?? [24, 24, 24];
			const [width, depth, height] = size;
			const scale =
				op.shape === "box"
					? null
					: op.shape === "cyl"
						? [1, depth / width, 1]
						: [1, depth / width, height / width];
			const expr = {
				box: `box(${coords(size)})`,
				cyl: `cyl(${coords([width / 2, height])}, segs=48)`,
				sphere: `sphere(${coords([width / 2])})`,
			}[op.shape];
			const x = Object.keys(parts).length
				? Math.max(...Object.values(parts).map((p) => p.bbox_max[0])) + 17
				: 0;
			const at = op.atMm ?? [x, 0, height / 2];
			const resize = scale?.some((f) => f !== 1)
				? ` | scale(${coords(scale)})`
				: "";
			return append(
				`${name} = ${expr}${resize} | move(${coords(at)}) | color(0.53,0.64,0.85)`,
				`${name} を追加`,
				name,
			);
		}
		default: {
			const part = parts[op.part];
			if (!part || !Object.hasOwn(parts, op.part))
				throw new StudioError(`不明な部品: ${op.part}`);
			const name = op.part;
			if (op.type === "remove")
				return append(`del("${name}")`, `${name} を削除`);
			if (op.type === "rename") {
				if (identifiersIn(source).has(op.name))
					throw new StudioError(`既に使われている名前です: ${op.name}`);
				return append(
					`${op.name} = ${name}\ndel("${name}")`,
					`${name} → ${op.name}`,
					op.name,
				);
			}
			const update = (fn: string, label: string) =>
				append(`${name} = ${name} | ${fn}`, `${name} ${label}`, name);
			switch (op.type) {
				case "boolean": {
					if (name === op.tool || !Object.hasOwn(parts, op.tool))
						throw new StudioError("加工に使う別の部品を選んでください");
					const tail = op.keepTool ? "" : `\ndel("${op.tool}")`;
					return append(
						`${name} = ${name} | ${op.operation}(${op.tool})${tail}`,
						`${name} をブーリアン加工`,
						name,
					);
				}
				case "bevel":
					return update(
						`bevel(${op.edges}, ${op.widthMm}, segs=${op.segs})`,
						"を面取り",
					);
				case "shell":
					return update(
						`shell(${op.wallMm}, open_top=${op.openTop})`,
						"を中空化",
					);
				case "array":
					return update(
						`array(${op.count}, step=(${coords(op.stepMm)}))`,
						"を配列",
					);
				case "mirror":
					return update(`mirror(${op.axis})`, "を反転");
				case "extrude":
					return update(`extrude(${op.face}, ${op.distanceMm})`, "を押し出し");
				case "inset":
					return update(
						`inset(${op.face}, ${op.widthMm}, depth=${op.depthMm})`,
						"を差し込み",
					);
				case "align":
					return update(
						`align(${op.axis}, ${op.anchor}, ${op.valueMm})`,
						"を整列",
					);
				case "section":
					return append(
						`section(${name}, ${op.zMm})`,
						`${name} の断面を計測`,
						name,
					);
			}
			if (op.type === "translate")
				return update(`move(${coords(op.deltaMm)})`, "を移動");
			if (op.type === "color") {
				const rgb = [1, 3, 5].map(
					(i) => Number.parseInt(op.hex.slice(i, i + 2), 16) / 255,
				);
				return update(`color(${coords(rgb)})`, "の色を変更");
			}
			if (op.type === "rotate" && op.pivot === "bottom" && !part.bottomCenter)
				throw new StudioError("下端の支点を計測できません");
			const pivot: Vec =
				op.type === "rotate"
					? rotationPoint(part, op.pivot ?? "center")
					: center(part);
			const fn =
				op.type === "rotate"
					? `rot(${coords(op.degrees)})`
					: `scale(${coords(op.factors)})`;
			return update(
				"move(" +
					coords(pivot.map((n) => -n)) +
					") | " +
					fn +
					" | move(" +
					coords(pivot) +
					")",
				op.type === "rotate" ? "を回転" : "を拡縮",
			);
		}
	}
}
