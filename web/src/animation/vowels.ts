// Shared order for the recorded syllables, audio analyser and five lip shapes.
export const vowels = [
	{
		label: "あ",
		id: "VowelA",
		width: 0.04,
		round: 0.1,
		opening: 1,
		f1: 800,
		f2: 1250,
	},
	{
		label: "い",
		id: "VowelI",
		width: 0.17,
		round: -0.2,
		opening: 0.48,
		f1: 310,
		f2: 2350,
	},
	{
		label: "う",
		id: "VowelU",
		width: -0.18,
		round: 0.72,
		opening: 0.52,
		f1: 360,
		f2: 1250,
	},
	{
		label: "え",
		id: "VowelE",
		width: 0.12,
		round: 0,
		opening: 0.74,
		f1: 530,
		f2: 1950,
	},
	{
		label: "お",
		id: "VowelO",
		width: -0.25,
		round: 1,
		opening: 0.87,
		f1: 550,
		f2: 900,
	},
] as const;

// A soft timbre cue, not a transcript. Compare energy near two resonances,
// allowing for different vocal ranges. Reject silence and flat spectra.
export function vowelWeights(spectrum: Float32Array, hzPerBin: number) {
	const peak = (freq: number, width: number) => {
		let best = -110;
		for (
			let i = Math.max(1, Math.floor((freq - width) / hzPerBin));
			i <= Math.min(spectrum.length - 1, Math.ceil((freq + width) / hzPerBin));
			i++
		) {
			const db = spectrum[i] ?? -110;
			if (Number.isFinite(db))
				best = Math.max(best, db - 9 * ((i * hzPerBin - freq) / width) ** 2);
		}
		return best;
	};
	if (!Number.isFinite(hzPerBin) || hzPerBin <= 0) return vowels.map(() => 0);
	const levels = vowels.map(
		(v) => peak(v.f1, 165) * 0.52 + peak(v.f2, 260) * 0.48,
	);
	const max = Math.max(...levels);
	const weights = levels.map((l) => Math.exp((l - max) / 5));
	const sum = weights.reduce((a, b) => a + b, 0);
	const confidence = Math.max(
		0,
		Math.min(1, (max + 86) / 24, (max - Math.min(...levels)) / 10),
	);
	return weights.map((w) => (confidence * w) / sum);
}
