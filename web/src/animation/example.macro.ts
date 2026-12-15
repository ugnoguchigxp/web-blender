import type { packExample } from "../../../examples/animation/prepare";

// Only an explicitly prepared, local example is included in the browser build.
export async function localExample(): Promise<ReturnType<
	typeof packExample
> | null> {
	const file = Bun.file("out/animation-preview.json");
	return (await file.exists()) ? file.json() : null;
}
