// Match Eumenes' assistant-speech envelope. Shape (smile / frown) remains
// owned by the selected clip. Lip shape is an optional, independent layer.
import { vowels, vowelWeights } from "./vowels";
export function mouthEnvelope(
	samples: Float32Array,
	previous: number,
	elapsed: number,
) {
	let power = 0;
	for (const v of samples) power += v * v;
	const rms = Math.sqrt(power / samples.length);
	if (!Number.isFinite(rms)) return 0;
	const target = Math.min(0.7, Math.max(0, (rms - 0.008) * 5));
	const dt = Math.min(0.1, Math.max(0, elapsed));
	const value =
		previous +
		(target - previous) *
			(1 - Math.exp(-dt / (target > previous ? 0.035 : 0.08)));
	return value < 0.001 ? 0 : value;
}

export function voiceTrack(element: HTMLAudioElement) {
	const samples = new Float32Array(1024);
	const spectrum = new Float32Array(samples.length / 2);
	const shape = vowels.map(() => 0);
	let context: AudioContext | undefined;
	let analyser: AnalyserNode | undefined;
	let last = 0,
		open = 0;
	return {
		get active() {
			return !element.paused && !element.ended;
		},
		get shape() {
			return shape;
		},
		get aperture() {
			return this.active ? open : 0;
		},
		async start() {
			if (!context) {
				context = new AudioContext();
				const source = context.createMediaElementSource(element);
				analyser = context.createAnalyser();
				analyser.fftSize = samples.length;
				analyser.smoothingTimeConstant = 0.35;
				source.connect(analyser);
				source.connect(context.destination);
			}
			last = context.currentTime;
			await context.resume();
		},
		read() {
			if (!this.active || context?.state !== "running" || !analyser) {
				open = 0;
				shape.fill(0);
				return 0;
			}
			analyser.getFloatTimeDomainData(samples);
			const dt = context.currentTime - last;
			open = mouthEnvelope(samples, open, dt);
			analyser.getFloatFrequencyData(spectrum);
			const blend = vowelWeights(spectrum, context.sampleRate / samples.length);
			const rate = 1 - Math.exp(-dt / 0.045);
			for (const [i, w] of blend.entries())
				shape[i] = Math.min(
					open / 0.7,
					(shape[i] ?? 0) * (1 - rate) + (w * rate * open) / 0.7,
				);
			last = context.currentTime;
			return open;
		},
		pause() {
			element.pause();
			shape.fill(0);
			open = 0;
		},
		dispose() {
			this.pause();
			void context?.close();
		},
	};
}
