import type { StudioError } from "./document";

export const inputLimit = 256 * 1024;

export async function readText(
	stream: ReadableStream<Uint8Array>,
	maxBytes: number,
	tooLarge: StudioError,
) {
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let remaining = maxBytes;
	let value = "";
	for await (const chunk of stream) {
		remaining -= chunk.byteLength;
		if (remaining < 0) throw tooLarge;
		value += decoder.decode(chunk, { stream: true });
	}
	return value + decoder.decode();
}
