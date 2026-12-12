import {
	type Change,
	center,
	type Part,
	type Vec,
} from "../../../shared/schemas/scene";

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
function scalarLines(source: string) {
	const lines = source.split("\n");
	const assignments = new Map<string, number | null>();
	let depth = 0;
	lines.forEach((line, i) => {
		// Ignore keywords inside calls, tuples, and lists. A second assignment
		// after a semicolon still disqualifies an otherwise editable parameter.
		const code = line.replace(/"[^"]*"|'[^']*'|#.*/g, "");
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
	op: Exclude<Change, { type: "restore" }>,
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
			const expr = {
				box: "box(24, 24, 24)",
				cyl: "cyl(12, 24, segs=48)",
				sphere: "sphere(12)",
			}[op.shape];
			let n = 1;
			const identifiers = new Set(source.match(/\w+/g));
			while (identifiers.has(op.shape + n)) n++;
			const name = op.shape + n;
			const x =
				Math.max(...Object.values(parts).map((p) => p.bbox_max[0])) + 17;
			return append(
				name +
					" = " +
					expr +
					" | move(" +
					coords([x, 0, 12]) +
					") | color(0.53,0.64,0.85)",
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
			const update = (fn: string, label: string) =>
				append(`${name} = ${name} | ${fn}`, `${name} ${label}`, name);
			if (op.type === "translate")
				return update(`move(${coords(op.deltaMm)})`, "を移動");
			if (op.type === "color") {
				const rgb = [1, 3, 5].map(
					(i) => Number.parseInt(op.hex.slice(i, i + 2), 16) / 255,
				);
				return update(`color(${coords(rgb)})`, "の色を変更");
			}
			const pivot: Vec = center(part);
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
