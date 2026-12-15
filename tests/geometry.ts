import type { GlbProbe } from "../api/modules/scene/probe";

export { type GlbProbe, glbProbe } from "../api/modules/scene/probe";
export function throughHole(
	probe: GlbProbe,
	x: number,
	y: number,
	radius: number,
) {
	const passes = (x: number, y: number) =>
		probe([x, y, -1], [0, 0, 1]) === undefined;
	const axes = [
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1],
	] as const;
	return (
		passes(x, y) &&
		axes.every(
			([dx, dy]) =>
				passes(x + dx * (radius - 0.05), y + dy * (radius - 0.05)) &&
				!passes(x + dx * (radius + 0.05), y + dy * (radius + 0.05)),
		)
	);
}
