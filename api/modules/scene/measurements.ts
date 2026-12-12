import type { ScultaSession } from "sculta-3d";
import type { Checks, Section } from "../../../shared/schemas/scene";

export type SectionRequest = Pick<Section, "part" | "zMm">;

export function queries(text: string) {
	return text
		.split("\n")
		.filter((l) => l.startsWith("query: "))
		.map((l) => l.slice(7));
}

export function sectionHeader(line: string) {
	const match =
		/^section\(([a-zA-Z]\w{0,63}), z=(-?[\d.]+)\): loops=(\d+)\b/.exec(line);
	if (!match?.[1]) return null;
	const zMm = Number(match[2]),
		loops = Number(match[3]);
	if (!Number.isFinite(zMm) || !Number.isSafeInteger(loops)) return null;
	return { part: match[1], zMm, loops };
}

function key(part: string, zMm: number) {
	return JSON.stringify([part, zMm]);
}

export function sectionRequests(checks: Checks) {
	return checks.flatMap((check): SectionRequest[] => {
		if (check.kind === "section") return [{ part: check.part, zMm: check.zMm }];
		if (check.kind === "slope")
			return check.zMm.map((zMm) => ({ part: check.part, zMm }));
		return [];
	});
}

export function measureSections(
	session: ScultaSession,
	parts: Record<string, unknown>,
	executionQueries: string[],
	requested: SectionRequest[],
) {
	const requests = new Map<string, SectionRequest>();
	for (const request of requested)
		requests.set(key(request.part, request.zMm), request);
	for (const line of executionQueries) {
		const section = sectionHeader(line);
		if (section && requests.size < 128) {
			const { part, zMm } = section;
			requests.set(key(part, zMm), { part, zMm });
		}
	}
	const result: Section[] = [];
	for (const { part, zMm } of requests.values()) {
		const missing = { part, zMm, loops: null, text: null };
		if (
			!Object.hasOwn(parts, part) ||
			!/^[a-zA-Z]\w{0,63}$/.test(part) ||
			!Number.isFinite(zMm)
		) {
			result.push(missing);
			continue;
		}
		try {
			const observation = session.eval(`section(${part}, ${zMm})`, {
				strict: true,
			});
			const line = queries(observation.text)[0];
			const section = line && sectionHeader(line);
			result.push(
				section &&
					observation.ok &&
					section.part === part &&
					Math.abs(section.zMm - zMm) <= 0.00051
					? { part, zMm, loops: section.loops, text: line }
					: missing,
			);
		} catch {
			result.push(missing);
		}
	}
	return result;
}

export function readSlope(
	expected: Extract<Checks[number], { kind: "slope" }>,
	sections: Section[],
) {
	const [lo, hi] = expected.zMm;
	if (hi - lo < 0.001) return null;
	const centerAt = (zMm: number) => {
		const section = sections.find(
			(s) => s.part === expected.part && s.zMm === zMm,
		);
		if (section?.loops !== 1 || !section.text) return null;
		const axes =
			/ xy=\[(-?[\d.]+),(-?[\d.]+)\]\.\.\[(-?[\d.]+),(-?[\d.]+)\]/.exec(
				section.text,
			);
		const axis = expected.axis === "x" ? 1 : 2;
		const value = axes
			? (Number(axes[axis]) + Number(axes[axis + 2])) / 2
			: NaN;
		return Number.isFinite(value) ? value : null;
	};
	const a = centerAt(lo),
		b = centerAt(hi);
	return a === null || b === null
		? null
		: (Math.atan2(b - a, hi - lo) * 180) / Math.PI;
}
